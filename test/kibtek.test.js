import test from "node:test";
import assert from "node:assert/strict";
import { fetchAccount } from "../src/kibtek.js";
import { nextRead, reportIsDue } from "../src/meter.js";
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

test("one report a day from 9 AM local, winter and summer", () => {
  const env = { TIMEZONE: "Europe/Athens", REPORT_HOUR: "9" };
  assert.equal(reportIsDue(env, Date.parse("2026-12-21T06:00:00Z"), null), false); // 08:00
  assert.equal(reportIsDue(env, Date.parse("2026-12-21T07:00:00Z"), null), true); // 09:00
  assert.equal(reportIsDue(env, Date.parse("2026-12-21T10:00:00Z"), "2026-12-21T07:01:00Z"), false); // sent today
  assert.equal(reportIsDue(env, Date.parse("2026-12-21T10:00:00Z"), "2026-12-21T04:00:00Z"), true); // last was 06:00
  assert.equal(reportIsDue(env, Date.parse("2026-12-22T07:20:00Z"), "2026-12-21T07:01:00Z"), true); // next day
  assert.equal(reportIsDue(env, Date.parse("2026-12-21T17:00:00Z"), null), false); // 19:00: too late, wait for tomorrow
  assert.equal(reportIsDue(env, Date.parse("2026-07-21T06:00:00Z"), null), true); // 09:00 in summer
});

test("prepaid meters are read every 3 hours on local 00/03/06/09…, postpaid hourly", () => {
  const env = { TIMEZONE: "Europe/Athens", READ_EVERY_HOURS: "3" };
  const at = (iso) => new Date(nextRead(env, { type: "prepaid" }, Date.parse(iso))).toISOString();
  assert.equal(at("2026-12-21T05:10:00Z"), "2026-12-21T07:00:00.000Z"); // 07:10 local → 09:00
  assert.equal(at("2026-12-21T07:00:30Z"), "2026-12-21T10:00:00.000Z"); // 09:00 → 12:00
  assert.equal(at("2026-07-21T06:00:30Z"), "2026-07-21T09:00:00.000Z"); // summer 09:00 → 12:00
  assert.equal(new Date(nextRead(env, { type: "postpaid" }, Date.parse("2026-12-21T05:10:00Z"))).toISOString(), "2026-12-21T06:00:00.000Z");
});

test("codes are always six digits", () => {
  for (let i = 0; i < 1000; i++) assert.match(randomCode(), /^\d{6}$/);
});
