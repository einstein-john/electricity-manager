import { fetchAccount } from "./kibtek.js";
import { analyse, buildReport } from "./report.js";
import { notify } from "./notify.js";

const HISTORY_KEY = "history";

async function run(env, { send = true, save = true } = {}) {
  let reading;
  try {
    reading = await fetchAccount(env.ACCOUNT_NUMBER);
  } catch (e) {
    const report = { text: `❌ Electricity monitor could not read account ${env.ACCOUNT_NUMBER}:\n${e.message}`, subject: "❌ Electricity monitor error", low: true };
    if (send) await notify(env, report);
    throw e;
  }

  const history = (env.READINGS && (await env.READINGS.get(HISTORY_KEY, "json"))) || [];
  const a = analyse(history, reading);
  if (save && env.READINGS) await env.READINGS.put(HISTORY_KEY, JSON.stringify(a.readings));

  const report = buildReport(reading, a, env);
  const result = send ? await notify(env, report) : { sent: [], errors: [] };
  if (result.errors.length) console.error(result.errors.join("\n"));
  return { reading, report: report.text, ...result };
}

export default {
  // Hourly cron (see wrangler.toml)
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(run(env));
  },

  // Endpoints are closed unless TRIGGER_TOKEN is set, and need ?token=<TRIGGER_TOKEN>.
  //   GET /status -> read the meter and return JSON (sends nothing)
  //   GET /report -> read the meter and send a report now
  // Every request is rate limited per IP; /report also has a global cooldown so the
  // bot can't be used to spam you. Manual calls don't touch the hourly history.
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("cf-connecting-ip") || "unknown";

    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: ip });
      if (!success) return text("Too many requests", 429, { "retry-after": "60" });
    }

    if (url.pathname !== "/report" && url.pathname !== "/status") return text("Not found", 404);
    if (!env.TRIGGER_TOKEN) return text("Disabled: set the TRIGGER_TOKEN secret to enable this endpoint", 403);
    if (!(await safeEqual(url.searchParams.get("token") || "", env.TRIGGER_TOKEN))) return text("Forbidden", 403);

    const send = url.pathname === "/report";
    if (send && env.READINGS) {
      const cooldown = Number(env.REPORT_COOLDOWN_SECONDS || 300);
      const last = Number(await env.READINGS.get(LAST_MANUAL_KEY)) || 0;
      const wait = Math.ceil(last / 1000 + cooldown - Date.now() / 1000);
      if (wait > 0) return text(`Report already sent recently, try again in ${wait}s`, 429, { "retry-after": String(wait) });
      await env.READINGS.put(LAST_MANUAL_KEY, String(Date.now()), { expirationTtl: Math.max(cooldown, 60) });
    }

    try {
      const out = await run(env, { send, save: false });
      return Response.json({ balance: out.reading.balance, warningLimit: out.reading.warningLimit, active: out.reading.active, sent: out.sent, errors: out.errors });
    } catch (e) {
      return Response.json({ error: e.message }, { status: 502 });
    }
  },
};

const LAST_MANUAL_KEY = "last-manual-report";

function text(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { "content-type": "text/plain", ...headers } });
}

// Constant-time comparison of the token via SHA-256 digests.
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((v) => crypto.subtle.digest("SHA-256", enc.encode(v))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}
