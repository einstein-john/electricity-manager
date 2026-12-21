import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => m.set(k, v) }; };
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
