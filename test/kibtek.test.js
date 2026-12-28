import test from "node:test";
import assert from "node:assert/strict";
import { fetchAccount } from "../src/kibtek.js";
import { isReportHour } from "../src/meter.js";
import { randomCode } from "../src/util.js";

const page = (acc, bal) => `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"${acc}","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400","dPrepaidBalance":"${bal}"}}}}</script>`;

test("fetchAccount retries when Kıb-Tek answers without the account", async () => {
  let calls = 0;
  const bad = `<script id="__NEXT_DATA__">{"page":"/","props":{"pageProps":{"sAccNoError":true}}}</script>`;
  globalThis.fetch = async () => new Response(++calls < 3 ? bad : page("1", 99));
  assert.equal((await fetchAccount("1", { attempts: 3, delays: [0, 0] })).balance, 99);
  calls = -10;
  await assert.rejects(fetchAccount("1", { attempts: 2, delays: [0] }), /sAccNoError.*after 2 tries/);
});

test("a page for a different account is rejected and retried", async () => {
  let calls = 0;
  globalThis.fetch = async () => new Response(++calls === 1 ? page("00999999", 512.3) : page("00123456", 300.25));
  assert.equal((await fetchAccount("00123456", { delays: [0, 0] })).balance, 300.25);
  globalThis.fetch = async () => new Response(page("00999999", 512.3));
  await assert.rejects(fetchAccount("00123456", { attempts: 2, delays: [0] }), /different account/);
});

test("report hours follow local time, winter and summer", () => {
  const env = { TIMEZONE: "Europe/Athens", REPORT_EVERY_HOURS: "6" };
  assert.equal(isReportHour(env, new Date("2026-12-21T16:00:00Z")), true); // 18:00
  assert.equal(isReportHour(env, new Date("2026-12-21T15:00:00Z")), false);
  assert.equal(isReportHour(env, new Date("2026-07-21T15:00:00Z")), true); // 18:00 in summer
});

test("codes are always six digits", () => {
  for (let i = 0; i < 1000; i++) assert.match(randomCode(), /^\d{6}$/);
});
