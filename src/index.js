import { fetchAccount } from "./kibtek.js";
import { analyse, buildReport } from "./report.js";
import { notify } from "./notify.js";

const HISTORY_KEY = "history";

async function run(env, { send = true } = {}) {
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
  if (env.READINGS) await env.READINGS.put(HISTORY_KEY, JSON.stringify(a.readings));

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

  // GET /report?token=...  -> fetch now and send a report
  // GET /status?token=...  -> fetch now and return JSON, without sending
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env.TRIGGER_TOKEN && url.searchParams.get("token") !== env.TRIGGER_TOKEN) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.pathname === "/report" || url.pathname === "/status") {
      try {
        const out = await run(env, { send: url.pathname === "/report" });
        return Response.json(out);
      } catch (e) {
        return Response.json({ error: e.message }, { status: 502 });
      }
    }
    return new Response("Electricity monitor is running. Use /status or /report.", { status: 200 });
  },
};
