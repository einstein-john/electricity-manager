import { fetchAccount } from "./kibtek.js";
import { analyse, buildReport, KEEP_HOURS } from "./report.js";
import { addReading, analysePostpaid, BILL_DAYS, CUTOFF_TL, buildPostpaidReport, postpaidAlerts } from "./postpaid.js";
import { notify } from "./notify.js";

const HISTORY_KEY = "history";
const STATUS_KEY = "status";

// ACCOUNT_TYPE is "prepaid" (default) or "postpaid". Postpaid data has its own KV keys per account,
// so switching type or account never mixes it with the prepaid history.
const isPostpaid = (env) => String(env.ACCOUNT_TYPE || "prepaid").trim().toLowerCase() === "postpaid";
const historyKey = async (env) => (isPostpaid(env) ? `postpaid:history:${await accountNumber(env)}` : HISTORY_KEY);
const statusKey = async (env) => (isPostpaid(env) ? `postpaid:status:${await accountNumber(env)}` : STATUS_KEY);

// send: true (always), false (never) or "auto" (cron: every REPORT_EVERY_HOURS hours, plus
// right away the first time the balance drops to the limit or the meter can't be read).
async function run(env, { send = true, save = true, now = new Date() } = {}) {
  env = await bindAccount(env);
  const auto = send === "auto" || send === "auto-quiet";
  const prevStatus = auto && env.READINGS ? (await env.READINGS.get(await statusKey(env), "json")) || {} : {};
  const postpaid = isPostpaid(env);
  // Postpaid has no routine reports, only alerts when something happens.
  const due = postpaid ? send === true : send === "auto" ? isReportHour(env, now) : send === "auto-quiet" ? false : send;

  let reading;
  try {
    reading = await fetchAccount(await accountNumber(env), { type: postpaid ? "postpaid" : "prepaid" });
  } catch (e) {
    const report = { text: `❌ Electricity monitor could not read your account:\n${e.message}`, subject: "❌ Electricity monitor error", low: true };
    const sendErr = due || (auto && prevStatus.lastOk !== false);
    const result = sendErr ? await notify(env, report) : null;
    if (save) await saveStatus(env, { ok: false, error: e.message, sent: result?.sent || [], low: Boolean(prevStatus.lastLow) });
    throw e;
  }

  const history = (env.READINGS && (await env.READINGS.get(await historyKey(env), "json"))) || [];
  if (postpaid) return runPostpaid(env, { reading, history, prevStatus, auto, due, save, now });

  const corrections = await getCorrections(env);
  const a = analyse(history, reading, Date.now(), corrections.chargeAt.map((t) => Date.parse(t)));
  if (save && env.READINGS) await env.READINGS.put(await historyKey(env), JSON.stringify(a.readings));

  const report = buildReport(reading, a, env);
  const sendNow = due || (auto && report.low && !prevStatus.lastLow);
  const result = sendNow ? await notify(env, report) : { sent: [], errors: [] };
  if (result.errors.length) console.error(result.errors.join("\n"));
  if (save || sendNow) await saveStatus(env, { ok: true, error: result.errors[0] || null, sent: result.sent, low: report.low, manual: !save });
  return { reading, report: report.text, ...result };
}

async function runPostpaid(env, { reading, history, prevStatus, auto, due, save, now }) {
  const readings = addReading(history, reading, now.getTime());
  if (save && env.READINGS && readings !== history) await env.READINGS.put(await historyKey(env), JSON.stringify(readings));

  const a = analysePostpaid(readings, now.getTime());
  const all = postpaidAlerts(a, now.getTime());
  const seen = prevStatus.alerted || [];
  const fresh = auto ? all.filter((x) => !seen.includes(x.key)) : [];
  const report = buildPostpaidReport(reading, a, fresh, env, now);
  const result = due || fresh.length ? await notify(env, report) : { sent: [], errors: [] };
  if (result.errors.length) console.error(result.errors.join("\n"));
  // Alerts that couldn't be delivered stay unmarked, so the next run tries again.
  // Sent ones stay marked while their reading is kept, even if Kıb-Tek hides the amount for a while.
  const kept = seen.filter((k) => readings.some((r) => k.endsWith(`:${r.t}`)));
  const alerted = auto ? [...kept, ...(result.sent.length ? fresh.map((x) => x.key) : [])] : undefined;
  if (save || result.sent.length || result.errors.length) {
    await saveStatus(env, { ok: true, error: result.errors[0] || null, sent: result.sent, low: report.low, manual: !save, alerted, alert: fresh.length > 0 });
  }
  return { reading, report: report.text, ...result };
}

export default {
  // Hourly cron (see wrangler.toml): always records a reading, sends Telegram only when due.
  // The :20 and :40 runs are catch-ups: they only do anything if this hour's reading failed.
  async scheduled(event, env, ctx) {
    const now = new Date(event.scheduledTime || Date.now());
    if (now.getUTCMinutes() >= 10) {
      ctx.waitUntil(catchUp(env, now));
      return;
    }
    ctx.waitUntil(run(env, { send: "auto", now }));
  },

  // Endpoints are closed unless TRIGGER_TOKEN is set, and need ?token=<TRIGGER_TOKEN>.
  //   GET /status -> read the meter and return JSON (sends nothing)
  //   GET /report -> read the meter and send a report now
  //   POST /auth/attempt {ip, ok}  -> dashboard PIN bookkeeping (10 wrong PINs blocks the IP)
  //   GET /auth/blocked            -> list blocked IPs
  //   GET /auth/unblock?ip=1.2.3.4 -> remove a block (or delete the "blocked:<ip>" key in KV)
  //   POST /history/remove?from=ISO&to=ISO -> delete bad readings in that window
  //   POST /history/record      -> take and store a reading now (no message)
  //   GET /corrections          -> the user's private corrections (payments not seen as a rise,
  //                                drops that were charges); PUT with a JSON body replaces them
  //   GET /history[?hours=168] -> stored hourly readings (up to 35 days) + status (no live call, cacheable)
  // Every request is rate limited per IP; /report also has a global cooldown so the
  // bot can't be used to spam you. Manual calls don't touch the hourly history.
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("cf-connecting-ip") || "unknown";

    if (env.LIMITER) {
      const { success } = await env.LIMITER.limit({ key: ip });
      if (!success) return text("Too many requests", 429, { "retry-after": "60" });
    }

    if (!["/report", "/status", "/history", "/history/remove", "/history/record", "/corrections", "/account"].includes(url.pathname) && !url.pathname.startsWith("/auth/")) return text("Not found", 404);
    if (!env.TRIGGER_TOKEN) return text("Disabled: set the TRIGGER_TOKEN secret to enable this endpoint", 403);
    if (!(await safeEqual(url.searchParams.get("token") || "", env.TRIGGER_TOKEN))) return text("Forbidden", 403);

    if (url.pathname.startsWith("/auth/")) return auth(request, env, url);

    // The Kıb-Tek account number lives in KV, not in the repo. PUT {"accountNumber": "..."} sets it.
    if (url.pathname === "/account") {
      if (request.method === "GET") return Response.json({ accountNumber: await accountNumber(env) });
      if (request.method !== "PUT") return text("Use GET or PUT", 405);
      const body = await request.json().catch(() => null);
      const acc = String(body?.accountNumber ?? "").replace(/\D/g, "");
      if (acc.length < 4 || acc.length > 20) return Response.json({ error: 'Body must be {"accountNumber": "digits"}' }, { status: 400 });
      await env.READINGS.put(ACCOUNT_KEY, acc);
      return Response.json({ accountNumber: acc });
    }

    if (url.pathname === "/corrections") {
      if (request.method === "GET") return Response.json(await getCorrections(env));
      if (request.method !== "PUT") return text("Use GET or PUT", 405);
      const body = await request.json().catch(() => null);
      const clean = cleanCorrections(body);
      if (!clean) return Response.json({ error: "Body must be {payments:[{time,paid,cleared?,note?}], chargeAt:[ISO]}" }, { status: 400 });
      await env.READINGS.put(CORRECTIONS_KEY, JSON.stringify(clean));
      return Response.json(clean);
    }

    // Stored hourly readings only: one KV read, no call to Kıb-Tek.
    if (url.pathname === "/history") return history(env, url);

    // Maintenance (POST only): drop bad readings, or take a reading now without sending.
    if (url.pathname === "/history/remove" || url.pathname === "/history/record") {
      if (request.method !== "POST") return text("Use POST", 405);
      if (url.pathname === "/history/record") {
        const out = await run(env, { send: false, save: true });
        return Response.json({ recorded: isPostpaid(env) ? { due: out.reading.due, active: out.reading.active } : out.reading.balance });
      }
      const from = Date.parse(url.searchParams.get("from")), to = Date.parse(url.searchParams.get("to"));
      if (!from || !to || to < from) return Response.json({ error: "?from=ISO&to=ISO required" }, { status: 400 });
      const key = await historyKey(env);
      const all = (await env.READINGS.get(key, "json")) || [];
      const keep = all.filter((r) => r.t < from || r.t > to);
      await env.READINGS.put(key, JSON.stringify(keep));
      return Response.json({ removed: all.length - keep.length, remaining: keep.length });
    }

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
      if (isPostpaid(env)) return Response.json({ type: "postpaid", due: out.reading.due, active: out.reading.active, fields: out.reading.fields, sent: out.sent, errors: out.errors });
      return Response.json({ balance: out.reading.balance, warningLimit: out.reading.warningLimit, active: out.reading.active, sent: out.sent, errors: out.errors });
    } catch (e) {
      return Response.json({ error: e.message }, { status: 502 });
    }
  },
};

const LAST_MANUAL_KEY = "last-manual-report";

// Retry within the hour when the on-the-hour reading failed (one KV read when nothing is needed).
async function catchUp(env, now) {
  if (!env.READINGS) return;
  const status = (await env.READINGS.get(await statusKey(env), "json")) || {};
  if (status.lastOk !== false) return;
  const lastSentAt = Date.parse(status.lastSent?.at || 0) || 0;
  const reportMissed = !isPostpaid(env) && isReportHour(env, now) && now - lastSentAt > 50 * 60e3;
  await run(env, { send: reportMissed ? true : "auto-quiet", now }).catch((e) => console.error(e.message));
}

// True on local hours 00, 06, 12, 18 (for the default of 6) in TIMEZONE.
export function isReportHour(env, now = new Date()) {
  const every = Math.max(1, Number(env.REPORT_EVERY_HOURS) || 6);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: env.TIMEZONE || "Europe/Istanbul", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour % every === 0;
}
const MAX_PIN_ATTEMPTS = 10;

// Wrong-PIN tracking for the dashboard. The dashboard checks the PIN itself and reports the
// result here with the visitor's IP; after MAX_PIN_ATTEMPTS failures the IP is blocked until
// you remove it (GET /auth/unblock?ip=... or delete the "blocked:<ip>" key in the KV namespace).
async function auth(request, env, url) {
  if (!env.READINGS) return Response.json({ error: "KV not bound" }, { status: 500 });
  const kv = env.READINGS;

  if (url.pathname === "/auth/attempt" && request.method === "POST") {
    const { ip, ok } = await request.json().catch(() => ({}));
    if (!ip || typeof ok !== "boolean") return Response.json({ error: "ip and ok required" }, { status: 400 });
    const blocked = await kv.get(`blocked:${ip}`, "json");
    if (blocked) return Response.json({ ok: false, blocked: true, remaining: 0 });
    if (ok) {
      await kv.delete(`pinfail:${ip}`);
      return Response.json({ ok: true, blocked: false, remaining: MAX_PIN_ATTEMPTS });
    }
    const fails = (Number(await kv.get(`pinfail:${ip}`)) || 0) + 1;
    if (fails >= MAX_PIN_ATTEMPTS) {
      await kv.put(`blocked:${ip}`, JSON.stringify({ at: new Date().toISOString(), attempts: fails }));
      await kv.delete(`pinfail:${ip}`);
      return Response.json({ ok: false, blocked: true, remaining: 0 });
    }
    await kv.put(`pinfail:${ip}`, String(fails));
    return Response.json({ ok: false, blocked: false, remaining: MAX_PIN_ATTEMPTS - fails });
  }

  if (url.pathname === "/auth/check") {
    const ip = url.searchParams.get("ip");
    return Response.json({ blocked: Boolean(ip && (await kv.get(`blocked:${ip}`))) });
  }

  if (url.pathname === "/auth/blocked") {
    const list = await kv.list({ prefix: "blocked:" });
    const items = await Promise.all(list.keys.map(async (k) => ({ ip: k.name.slice(8), ...((await kv.get(k.name, "json")) || {}) })));
    return Response.json({ blocked: items });
  }

  if (url.pathname === "/auth/unblock") {
    const ip = url.searchParams.get("ip");
    if (!ip) return Response.json({ error: "?ip= required" }, { status: 400 });
    await Promise.all([kv.delete(`blocked:${ip}`), kv.delete(`pinfail:${ip}`)]);
    return Response.json({ unblocked: ip });
  }

  return text("Not found", 404);
}

// Small status record for the dashboard: last run, last message sent, last low-balance alert.
async function saveStatus(env, { ok, error, sent, low, manual = false, alerted, alert = false }) {
  if (!env.READINGS) return;
  const prev = (await env.READINGS.get(await statusKey(env), "json")) || {};
  const now = new Date().toISOString();
  const next = { ...prev, lastRunAt: manual ? prev.lastRunAt : now, lastOk: ok, lastError: error || null };
  if (!manual) next.lastLow = low;
  if (alerted) next.alerted = alerted;
  if (alert && sent.length) next.lastAlertAt = now;
  if (sent.length) next.lastSent = { at: now, channels: sent, low, manual };
  if (low && sent.length) next.lastLowAlertAt = now;
  await env.READINGS.put(await statusKey(env), JSON.stringify(next));
}

async function history(env, url) {
  if (isPostpaid(env)) return postpaidHistory(env);
  const hours = Math.min(Math.max(Number(url.searchParams.get("hours")) || 168, 1), KEEP_HOURS);
  const [all, status, corrections] = env.READINGS
    ? await Promise.all([env.READINGS.get(await historyKey(env), "json"), env.READINGS.get(await statusKey(env), "json"), getCorrections(env)])
    : [null, null, { payments: [], chargeAt: [] }];
  const since = Date.now() - hours * 3600e3;
  const readings = (all || []).filter((r) => r.t >= since).map((r) => ({ time: new Date(r.t).toISOString(), balance: r.b }));
  const latest = readings[readings.length - 1] || null;
  return Response.json(
    {
      account: await accountNumber(env),
      lowBalanceTl: env.LOW_BALANCE_TL ? Number(env.LOW_BALANCE_TL) : null,
      channels: { telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), email: Boolean(env.RESEND_API_KEY) },
      status: status || {},
      latest,
      readings,
      corrections,
    },
    // Readings only change once an hour, so let callers cache for 5 minutes.
    { headers: { "cache-control": "private, max-age=300" } },
  );
}

async function postpaidHistory(env) {
  env = await bindAccount(env);
  const [all, status] = env.READINGS
    ? await Promise.all([env.READINGS.get(await historyKey(env), "json"), env.READINGS.get(await statusKey(env), "json")])
    : [null, null];
  const { alerted, ...rest } = status || {};
  const iso = (t) => (t === null ? null : new Date(t).toISOString());
  const a = analysePostpaid(all || []);
  return Response.json(
    {
      type: "postpaid",
      account: await accountNumber(env),
      channels: { telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), email: Boolean(env.RESEND_API_KEY) },
      status: rest,
      billDays: BILL_DAYS,
      cutoffTl: CUTOFF_TL,
      due: a.due,
      lastDue: a.lastDue,
      active: a.active,
      overdue: a.overdue,
      nextDueBy: iso(a.nextDueBy),
      open: a.open.map((b) => ({ seen: iso(b.t), amount: b.amount, left: b.left, dueBy: iso(b.dueBy) })),
      events: a.events.map((e) => ({ time: iso(e.t), kind: e.kind, amount: e.amount ?? null })),
    },
    { headers: { "cache-control": "private, max-age=300" } },
  );
}

// The account number: KV first (private), then an ACCOUNT_NUMBER variable if one is set.
const ACCOUNT_KEY = "account";
async function accountNumber(env) {
  return env.boundAccount ?? ((env.READINGS && (await env.READINGS.get(ACCOUNT_KEY))) || env.ACCOUNT_NUMBER || "");
}
// Fixes the account for one whole operation, so changing it with PUT /account halfway through
// can't put one account's reading into another account's history.
async function bindAccount(env) {
  return { ...env, boundAccount: await accountNumber(env) };
}

// The user's private corrections, kept in KV so they never end up in the repository.
const CORRECTIONS_KEY = "corrections";
async function getCorrections(env) {
  const c = env.READINGS ? await env.READINGS.get(CORRECTIONS_KEY, "json") : null;
  return cleanCorrections(c) || { payments: [], chargeAt: [] };
}
function cleanCorrections(c) {
  if (!c || typeof c !== "object") return null;
  const iso = (t) => typeof t === "string" && !Number.isNaN(Date.parse(t));
  const payments = Array.isArray(c.payments) ? c.payments : [];
  const chargeAt = Array.isArray(c.chargeAt) ? c.chargeAt : [];
  if (!payments.every((p) => p && iso(p.time) && typeof p.paid === "number" && (p.cleared === undefined || typeof p.cleared === "number"))) return null;
  if (!chargeAt.every(iso)) return null;
  return {
    payments: payments.map((p) => ({ time: p.time, paid: p.paid, cleared: p.cleared || 0, ...(typeof p.note === "string" ? { note: p.note.slice(0, 200) } : {}) })),
    chargeAt,
  };
}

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
