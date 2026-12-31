import { app } from "./app.js";
import { fetchAccount } from "./kibtek.js";
import { history, readDue, sendReport } from "./meter.js";
import { KEEP_HOURS } from "./report.js";
import { addReading, cleanCorrections, ensureOwner, followedMeters, owner } from "./store.js";
import { isDailyLimit, json, safeEqual } from "./util.js";

export default {
  // Every 5 minutes (see wrangler.toml): reads the meters that are due, each about once an hour.
  async scheduled(event, env, ctx) {
    const now = event.scheduledTime || Date.now();
    ctx.waitUntil(ensureOwner(env).then(() => readDue(env, now)));
  },

  // Everything needs TRIGGER_TOKEN, as "Authorization: Bearer" or ?token=.
  //   /app/*                    -> the dashboard's API for signed-in people (src/app.js)
  // Maintenance, always on the owner's first meter, or another of theirs with ?account=:
  //   GET  /status              -> read the meter and return JSON (sends nothing)
  //   GET  /report              -> read the meter and send a report now
  //   GET  /history[?hours=168] -> stored readings (up to 35 days) + status, no live call
  //   POST /history/remove?from=ISO&to=ISO -> delete bad readings in that window
  //   POST /history/record      -> take and store a reading now (no message)
  //   GET/PUT /corrections      -> payments not seen as a rise, and drops that were charges
  //   GET  /account             -> the owner's electricity number (change it in the app)
  async fetch(request, env) {
    const url = new URL(request.url);
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    const trusted = Boolean(env.TRIGGER_TOKEN) && (await safeEqual(bearer || url.searchParams.get("token") || "", env.TRIGGER_TOKEN));

    // All dashboard traffic comes from the same few servers, so for trusted calls the limit is
    // per visitor (passed on by the dashboard), not per caller.
    if (env.LIMITER) {
      const caller = request.headers.get("cf-connecting-ip") || "unknown";
      const key = trusted ? `visitor:${request.headers.get("x-client-ip") || caller}` : caller;
      const { success } = await env.LIMITER.limit({ key });
      if (!success) return json({ error: "Too many requests. Wait a minute and try again." }, 429, { "retry-after": "60" });
    }
    if (!env.TRIGGER_TOKEN) return json({ error: "Disabled: set the TRIGGER_TOKEN secret" }, 403);
    if (!trusted) return json({ error: "Forbidden" }, 403);

    try {
      await ensureOwner(env);
      if (url.pathname.startsWith("/app/")) return await app(request, env, url.pathname.slice(4));
      return await maintenance(request, env, url);
    } catch (e) {
      if (!isDailyLimit(e)) throw e;
      console.error(e.message);
      return json({ error: "VoltWise has reached its daily limit", limit: "day" }, 503); // the dashboard has a screen for this
    }
  },
};

async function maintenance(request, env, url) {
  const db = env.DB;
  const me = await owner(db);
  const meters = (await followedMeters(db, me.id)).filter((m) => m.manager), account = url.searchParams.get("account");
  const meter = account ? meters.find((m) => m.account === account) : meters[0];
  if (!meter) return json({ error: account ? "The owner doesn't follow this number" : "The owner has no meter yet" }, account ? 404 : 409);
  const route = `${request.method} ${url.pathname}`;

  if (route === "GET /history") {
    const hours = Math.min(Math.max(Number(url.searchParams.get("hours")) || 168, 1), KEEP_HOURS);
    return json(await history(env, me, meter, hours));
  }
  if (route === "GET /account") return json({ accountNumber: meter.account });
  if (route === "GET /corrections") return json(meter.corrections);
  if (route === "PUT /corrections") {
    const clean = cleanCorrections(await request.json().catch(() => null));
    if (!clean) return json({ error: "Body must be {payments:[{time,paid,cleared?,note?}], chargeAt:[ISO]}" }, 400);
    await db.prepare("UPDATE meters SET corrections = ? WHERE id = ?").bind(JSON.stringify(clean), meter.id).run();
    return json(clean);
  }
  if (route === "POST /history/remove") {
    const from = Date.parse(url.searchParams.get("from")), to = Date.parse(url.searchParams.get("to"));
    if (!from || !to || to < from) return json({ error: "?from=ISO&to=ISO required" }, 400);
    const gone = await db.prepare("DELETE FROM readings WHERE meter_id = ? AND t BETWEEN ? AND ?").bind(meter.id, from, to).run();
    return json({ removed: gone.meta.changes });
  }
  try {
    if (route === "GET /report") {
      const out = await sendReport(env, me, meter);
      return json({ balance: out.reading.balance, due: out.reading.due, sent: out.sent, errors: out.errors });
    }
    if (route === "GET /status" || route === "POST /history/record") {
      const r = await fetchAccount(meter.account, { type: meter.type });
      if (request.method === "POST") await addReading(db, meter.id, Date.now(), r, meter.type);
      return json({ balance: r.balance, warningLimit: r.warningLimit, due: r.due, fields: r.fields, active: r.active, recorded: request.method === "POST" });
    }
  } catch (e) {
    if (isDailyLimit(e)) throw e;
    return json({ error: e.message }, 502);
  }
  return json({ error: "Not found" }, 404);
}
