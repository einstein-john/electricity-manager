import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const kv = () => { const m = new Map(); return { get: async (k, type) => { const v = m.get(k) ?? null; return type === "json" && v !== null ? JSON.parse(v) : v; }, put: async (k, v) => m.set(k, v) }; };
const req = (path, ip = "1.2.3.4") => new Request(`https://w.dev${path}`, { headers: { "cf-connecting-ip": ip } });

test("endpoints are closed without TRIGGER_TOKEN", async () => {
  const r = await worker.fetch(req("/status?token=x"), { READINGS: kv() });
  assert.equal(r.status, 403);
});

test("wrong token is rejected, unknown paths 404", async () => {
  const env = { TRIGGER_TOKEN: "secret", READINGS: kv() };
  assert.equal((await worker.fetch(req("/report?token=nope"), env)).status, 403);
  assert.equal((await worker.fetch(req("/"), env)).status, 404);
});

test("rate limiter blocks with 429", async () => {
  const env = { TRIGGER_TOKEN: "secret", LIMITER: { limit: async () => ({ success: false }) } };
  const r = await worker.fetch(req("/status?token=secret"), env);
  assert.equal(r.status, 429);
});

test("/report cooldown blocks a second call", async () => {
  const READINGS = kv();
  await READINGS.put("last-manual-report", String(Date.now()));
  const r = await worker.fetch(req("/report?token=secret"), { TRIGGER_TOKEN: "secret", READINGS });
  assert.equal(r.status, 429);
});

test("/history returns stored readings without a live call", async () => {
  const READINGS = kv();
  const now = Date.now();
  await READINGS.put("history", JSON.stringify([{ t: now - 3 * 3600e3, b: 380 }, { t: now - 3600e3, b: 375.5 }]));
  globalThis.fetch = () => { throw new Error("must not call Kıb-Tek"); };
  const r = await worker.fetch(req("/history?token=secret&hours=2"), { TRIGGER_TOKEN: "secret", READINGS, ACCOUNT_NUMBER: "00123456", LOW_BALANCE_TL: "200" });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.readings.length, 1);
  assert.equal(j.latest.balance, 375.5);
  assert.equal(j.lowBalanceTl, 200);
  assert.match(r.headers.get("cache-control"), /max-age=300/);
});

test("/report records status that /history returns", async () => {
  const READINGS = kv();
  const page = `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"00123456","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"150.5"}}}}</script>`;
  globalThis.fetch = async (u) => String(u).includes("telegram") ? new Response("{}") : new Response(page);
  const env = { TRIGGER_TOKEN: "secret", READINGS, ACCOUNT_NUMBER: "00123456", LOW_BALANCE_TL: "200", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  const r = await worker.fetch(req("/report?token=secret"), env);
  assert.deepEqual((await r.json()).sent, ["telegram"]);
  const h = await (await worker.fetch(req("/history?token=secret"), env)).json();
  assert.equal(h.status.lastSent.manual, true);
  assert.ok(h.status.lastLowAlertAt);
  assert.equal(h.channels.telegram, true);
  assert.equal(h.readings.length, 0); // manual calls don't add readings
});

test("10 wrong PINs block the IP until unblocked", async () => {
  const m = new Map();
  const READINGS = {
    get: async (k, t) => { const v = m.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; },
    put: async (k, v) => m.set(k, v), delete: async (k) => m.delete(k),
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }),
  };
  const env = { TRIGGER_TOKEN: "secret", READINGS };
  const attempt = async (ok, ip = "9.9.9.9") => (await worker.fetch(new Request("https://w.dev/auth/attempt?token=secret", { method: "POST", body: JSON.stringify({ ip, ok }) }), env)).json();
  let r;
  for (let i = 1; i <= 9; i++) { r = await attempt(false); assert.equal(r.remaining, 10 - i); }
  r = await attempt(false);
  assert.equal(r.blocked, true);
  assert.equal((await attempt(true)).ok, false); // right PIN still refused while blocked
  assert.equal((await attempt(true, "8.8.8.8")).ok, true); // other IPs unaffected
  const list = await (await worker.fetch(req("/auth/blocked?token=secret"), env)).json();
  assert.deepEqual(list.blocked.map((b) => b.ip), ["9.9.9.9"]);
  await worker.fetch(req("/auth/unblock?ip=9.9.9.9&token=secret"), env);
  assert.equal((await attempt(true)).ok, true);
});

test("cron sends Telegram only every 6 hours, but low balance right away once", async () => {
  const { isReportHour } = await import("../src/index.js");
  const env0 = { TIMEZONE: "Europe/Istanbul", REPORT_EVERY_HOURS: "6" };
  assert.equal(isReportHour(env0, new Date("2026-12-21T15:00:00Z")), true);  // 18:00 local
  assert.equal(isReportHour(env0, new Date("2026-12-21T16:00:00Z")), false); // 19:00 local

  const m = new Map();
  const READINGS = { get: async (k, t) => { const v = m.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; }, put: async (k, v) => m.set(k, v) };
  let balance = 300, sent = 0;
  globalThis.fetch = async (u) => {
    if (String(u).includes("telegram")) { sent++; return new Response("{}"); }
    return new Response(`<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"1","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"${balance}"}}}}</script>`);
  };
  const env = { ...env0, READINGS, ACCOUNT_NUMBER: "1", LOW_BALANCE_TL: "200", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  const tick = async (iso) => { const p = []; await worker.scheduled({ scheduledTime: Date.parse(iso) }, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
  await tick("2026-12-21T16:00:00Z"); assert.equal(sent, 0);   // 19:00, not due
  await tick("2026-12-21T21:00:00Z"); assert.equal(sent, 1);   // 00:00, due
  balance = 150;
  await tick("2026-12-21T22:00:00Z"); assert.equal(sent, 2);   // first time low: alert now
  await tick("2026-12-21T23:00:00Z"); assert.equal(sent, 2);   // still low: no repeat
  assert.equal(JSON.parse(m.get("history")).length, 4);        // every hour still recorded
});

test("/history/remove drops readings in a window", async () => {
  const READINGS = kv();
  await READINGS.put("history", JSON.stringify([{ t: Date.parse("2026-12-22T00:00:00Z"), b: 1 }, { t: Date.parse("2026-12-22T03:00:00Z"), b: 2 }, { t: Date.parse("2026-12-22T06:00:00Z"), b: 3 }]));
  const env = { TRIGGER_TOKEN: "secret", READINGS };
  assert.equal((await worker.fetch(req("/history/remove?token=secret&from=2026-12-22T00:00:00Z&to=2026-12-22T05:30:00Z"), env)).status, 405);
  const r = await worker.fetch(new Request("https://w.dev/history/remove?token=secret&from=2026-12-22T00:00:00Z&to=2026-12-22T05:30:00Z", { method: "POST" }), env);
  assert.deepEqual(await r.json(), { removed: 2, remaining: 1 });
});

test("fetchAccount retries when Kıb-Tek answers without the account", async () => {
  const { fetchAccount } = await import("../src/kibtek.js");
  let calls = 0;
  const good = `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"1","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"99"}}}}</script>`;
  const bad = `<script id="__NEXT_DATA__">{"page":"/","props":{"pageProps":{"sAccNoError":true}}}</script>`;
  globalThis.fetch = async () => new Response(++calls < 3 ? bad : good);
  const a = await fetchAccount("1", { attempts: 3, delays: [0, 0] });
  assert.equal(a.balance, 99);
  calls = -10;
  await assert.rejects(fetchAccount("1", { attempts: 2, delays: [0] }), /sAccNoError.*after 2 tries/);
});

test("catch-up run at :20 only works when the hourly reading failed", async () => {
  const m = new Map();
  const READINGS = { get: async (k, t) => { const v = m.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; }, put: async (k, v) => m.set(k, v) };
  let kib = 0, tg = 0;
  globalThis.fetch = async (u) => {
    if (String(u).includes("telegram")) { tg++; return new Response("{}"); }
    kib++;
    return new Response(`<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"1","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"300"}}}}</script>`);
  };
  const env = { TIMEZONE: "Europe/Istanbul", READINGS, ACCOUNT_NUMBER: "1", LOW_BALANCE_TL: "200", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  const tick = async (iso) => { const p = []; await worker.scheduled({ scheduledTime: Date.parse(iso) }, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
  m.set("status", JSON.stringify({ lastOk: true }));
  await tick("2026-12-26T05:20:00Z"); assert.equal(kib, 0);           // last run fine: nothing to do
  m.set("status", JSON.stringify({ lastOk: false, lastSent: { at: "2026-12-26T01:00:00Z" } }));
  await tick("2026-12-26T05:20:00Z"); assert.equal(kib, 1); assert.equal(tg, 0); // 08:20 local: retry, no report
  m.set("status", JSON.stringify({ lastOk: false, lastSent: { at: "2026-12-26T01:00:00Z" } }));
  await tick("2026-12-26T03:20:00Z"); assert.equal(tg, 1);            // 06:20 local: missed 06:00 report, send it now
  assert.equal(JSON.parse(m.get("status")).lastOk, true);
});

test("a page for a different account is rejected and retried", async () => {
  const { fetchAccount } = await import("../src/kibtek.js");
  const page = (acc, bal) => `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"${acc}","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"${bal}"}}}}</script>`;
  let calls = 0;
  globalThis.fetch = async () => new Response(++calls === 1 ? page("00999999", 512.30) : page("00123456", 300.25));
  assert.equal((await fetchAccount("00123456", { delays: [0, 0] })).balance, 300.25);
  globalThis.fetch = async () => new Response(page("00999999", 512.30));
  await assert.rejects(fetchAccount("00123456", { attempts: 2, delays: [0] }), /different account/);
});

test("/corrections are stored in KV, validated, and returned with /history", async () => {
  const READINGS = kv();
  const env = { TRIGGER_TOKEN: "secret", READINGS };
  const put = (body) => worker.fetch(new Request("https://w.dev/corrections?token=secret", { method: "PUT", body: JSON.stringify(body), headers: { "cf-connecting-ip": "1.2.3.4" } }), env);
  assert.equal((await put({ payments: [{ time: "nope", paid: 1 }] })).status, 400);
  const c = { payments: [{ time: "2026-01-01T10:00:00Z", paid: 500, cleared: 100, note: "x" }], chargeAt: ["2026-01-02T03:00:00Z"] };
  assert.equal((await put(c)).status, 200);
  assert.deepEqual(await (await worker.fetch(req("/corrections?token=secret"), env)).json(), c);
  assert.deepEqual((await (await worker.fetch(req("/history?token=secret"), env)).json()).corrections, c);
});

test("/account is stored in KV and used ahead of the ACCOUNT_NUMBER variable", async () => {
  const READINGS = kv();
  const env = { TRIGGER_TOKEN: "secret", READINGS, ACCOUNT_NUMBER: "00000001" };
  const put = (body) => worker.fetch(new Request("https://w.dev/account?token=secret", { method: "PUT", body: JSON.stringify(body), headers: { "cf-connecting-ip": "1.2.3.4" } }), env);
  assert.equal((await (await worker.fetch(req("/account?token=secret"), env)).json()).accountNumber, "00000001");
  assert.equal((await put({ accountNumber: "x" })).status, 400);
  assert.equal((await put({ accountNumber: "00123456" })).status, 200);
  assert.equal((await (await worker.fetch(req("/history?token=secret"), env)).json()).account, "00123456");
});
