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
  const r = await worker.fetch(req("/history?token=secret&hours=2"), { TRIGGER_TOKEN: "secret", READINGS, ACCOUNT_NUMBER: "00381584", LOW_BALANCE_TL: "200" });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.readings.length, 1);
  assert.equal(j.latest.balance, 375.5);
  assert.equal(j.lowBalanceTl, 200);
  assert.match(r.headers.get("cache-control"), /max-age=300/);
});

test("/report records status that /history returns", async () => {
  const READINGS = kv();
  const page = `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"00381584","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"150.5"}}}}</script>`;
  globalThis.fetch = async (u) => String(u).includes("telegram") ? new Response("{}") : new Response(page);
  const env = { TRIGGER_TOKEN: "secret", READINGS, ACCOUNT_NUMBER: "00381584", LOW_BALANCE_TL: "200", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  const r = await worker.fetch(req("/report?token=secret"), env);
  assert.deepEqual((await r.json()).sent, ["telegram"]);
  const h = await (await worker.fetch(req("/history?token=secret"), env)).json();
  assert.equal(h.status.lastSent.manual, true);
  assert.ok(h.status.lastLowAlertAt);
  assert.equal(h.channels.telegram, true);
  assert.equal(h.readings.length, 0); // manual calls don't add readings
});
