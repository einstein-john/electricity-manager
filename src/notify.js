import { sendPush } from "./push.js";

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

// Sends the owner a Telegram message. Throws if Telegram refuses it.
export async function sendTelegram(env, text, { quiet = false } = {}) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_notification: quiet }),
  });
  if (!r.ok) throw new Error(`Telegram HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// Where a person's reports go. The owner keeps the Telegram bot (and REPORT_EMAIL_TO, if set);
// everyone else gets email at the address they sign in with.
export function channels(env, user) {
  if (!user.is_owner) return { telegram: false, email: user.email ? [user.email] : [] };
  const telegram = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  const email = env.REPORT_EMAIL_TO ? env.REPORT_EMAIL_TO.split(",").map((s) => s.trim()) : !telegram && user.email ? [user.email] : [];
  return { telegram, email };
}

// `push` also sends report.push to the person's own devices: for alerts, not for routine reports.
export async function notify(env, user, report, { push = false } = {}) {
  const to = channels(env, user);
  const sent = [];
  const errors = [];

  if (to.telegram) {
    try {
      await sendTelegram(env, report.text, { quiet: !report.low });
      sent.push("telegram");
    } catch (e) { errors.push(String(e.message || e)); }
  }

  if (to.email.length) {
    try {
      await sendEmail(env, { to: to.email, subject: report.subject, text: report.text });
      sent.push("email");
    } catch (e) { errors.push(String(e.message || e)); }
  }

  if (push) {
    try {
      const out = await sendPush(env, user, report.push);
      if (out.sent) sent.push("push");
      errors.push(...out.errors);
    } catch (e) { errors.push(String(e.message || e)); }
  }

  if (!sent.length && !errors.length) errors.push("No report channel configured: set the Telegram or Resend secrets.");
  return { sent, errors };
}
