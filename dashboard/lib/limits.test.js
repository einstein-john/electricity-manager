import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { backAt, isWorkerLimit, limitOf } from "./limits.js";
import { TR } from "./tr.js";

const answer = (status, error) => new Response("", { status, headers: error ? { "x-vercel-error": error } : {} });

test("Cloudflare's daily limit is told apart from its other errors", () => {
  assert.equal(isWorkerLimit(429, JSON.stringify({ status: 429, error_code: 1027, cloudflare_error: true })), true);
  assert.equal(isWorkerLimit(429, "error code: 1027"), true);
  assert.equal(isWorkerLimit(429, "<title>Error 1027</title>"), true);
  assert.equal(isWorkerLimit(500, "error code: 1101"), false);
  assert.equal(isWorkerLimit(429, '{"error":"Too many requests. Wait a minute and try again."}'), false);
  assert.equal(isWorkerLimit(200, '{"note":"error code: 1027"}'), false);
});

test("what stopped an answer", () => {
  assert.equal(limitOf(answer(503), { limit: "day" }), "day");
  assert.equal(limitOf(answer(402, "DEPLOYMENT_DISABLED"), {}), "hosting");
  assert.equal(limitOf(answer(503, "DEPLOYMENT_PAUSED"), {}), "hosting");
  assert.equal(limitOf(answer(504, "FUNCTION_INVOCATION_TIMEOUT"), {}), null);
  assert.equal(limitOf(answer(503), { error: "x" }), null);
  assert.equal(limitOf(answer(200), {}), null);
});

test("the limit ends at midnight UTC, shown on the person's clock", () => {
  assert.equal(backAt(Date.parse("2026-12-29T13:00:00Z"), "Europe/Athens"), "02:00");
  assert.equal(backAt(Date.parse("2026-07-01T00:00:00Z"), "Europe/Athens"), "03:00");
});

// The real public/sw.js, with just enough of a browser around it.
const sw = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
async function open(res, { mode = "navigate", preload } = {}) {
  const on = {}, origin = "https://app.example.com";
  const text = vm.runInNewContext(`${sw}\nTEXT`, { self: { location: { origin }, addEventListener: (k, f) => { on[k] = f; } }, URL, Response, fetch: async () => res });
  let got = null;
  on.fetch({ request: { mode, url: `${origin}/` }, preloadResponse: Promise.resolve(preload), respondWith: (r) => { got = r; } });
  return { got: await got, text };
}

test("a paused app shows our own page, and nothing else is touched", async () => {
  const { got, text } = await open(answer(402, "DEPLOYMENT_DISABLED"));
  assert.equal(got.status, 503);
  assert.ok((await got.text()).includes(text.en.why));
  assert.ok((await (await open(null, { preload: answer(503, "DEPLOYMENT_PAUSED") })).got.text()).includes(text.tr.why));
  for (const res of [answer(200), answer(404), answer(500, "FUNCTION_INVOCATION_FAILED")]) assert.equal((await open(res)).got, res);
  assert.equal((await open(answer(402), { mode: "cors" })).got, null);
});

test("that page says the same as the app", async () => {
  const { text } = await open(answer(200));
  const screen = readFileSync(new URL("../app/Limit.js", import.meta.url), "utf8");
  for (const [k, en] of Object.entries(text.en)) {
    assert.ok(screen.includes(`t("${en}")`), en);
    assert.equal(text.tr[k], TR[en]);
  }
});
