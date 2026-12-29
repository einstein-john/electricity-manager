import { MAX_DEVICES, sendPush } from "./push.js";
import { botFor, ownerBot, sendOwn, sendTelegram } from "./telegram.js";

// Sends one email through Resend. Throws if Resend refuses it.
export async function sendEmail(env, { to, subject, text, html }) {
  const from = env.EMAIL_FROM || env.REPORT_EMAIL_FROM;
  if (!env.RESEND_API_KEY || !from) throw new Error("Email is not set up: RESEND_API_KEY and EMAIL_FROM are needed");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({ from, to, subject, text, ...(html ? { html } : {}) }),
  });
  if (!r.ok) throw new Error(`Resend HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// Where a person's reports go: their own Telegram bot if they connected one, or the owner's from
// the secrets (plus REPORT_EMAIL_TO, if set). Everyone else gets email at their sign-in address.
export function channels(env, user, bot) {
  const own = bot?.chat_id ? bot : null;
  const telegram = Boolean(own || (user.is_owner && ownerBot(env)));
  const extra = user.is_owner && env.REPORT_EMAIL_TO ? env.REPORT_EMAIL_TO.split(",").map((s) => s.trim()) : [];
  return { own, telegram, email: extra.length || telegram || !user.email ? extra : [user.email] };
}

// `push` also sends report.push to the person's own devices: for alerts, not for routine reports.
// `fallback` emails the person if their own bot fails: also not for routine reports.
export async function notify(env, user, report, { push = false, fallback = false } = {}) {
  const to = channels(env, user, await botFor(env, user));
  const sent = [];
  const errors = [];
  let devices = MAX_DEVICES;

  if (to.telegram) {
    try {
      const quiet = { quiet: !report.low };
      await (to.own ? sendOwn(env, to.own, report.text, quiet) : sendTelegram(env, report.text, quiet));
      sent.push("telegram");
    } catch (e) {
      errors.push(String(e.message || e));
      if (to.own && fallback && !to.email.length && user.email) {
        to.email = [user.email];
        devices -= 1; // the extra email takes a device's place, to stay within the requests BATCH counts on
      }
    }
  }

  if (to.email.length) {
    try {
      await sendEmail(env, { to: to.email, subject: report.subject, text: report.text });
      sent.push("email");
    } catch (e) { errors.push(String(e.message || e)); }
  }

  if (push) {
    try {
      const out = await sendPush(env, user, report.push, devices);
      if (out.sent) sent.push("push");
      errors.push(...out.errors);
    } catch (e) { errors.push(String(e.message || e)); }
  }

  if (!sent.length && !errors.length) errors.push("No report channel configured: set the Telegram or Resend secrets.");
  return { sent, errors };
}
