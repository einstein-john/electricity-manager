import test from "node:test";
import assert from "node:assert/strict";
import { parseAccountPage } from "../src/kibtek.js";
import { analyse, buildReport } from "../src/report.js";

const page = `<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"account":{"sAccNo":"00381584","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"400.0000","dPrepaidBalance":"371.0200"}}}}</script></html>`;
const env = { TIMEZONE: "Europe/Istanbul" };
const H = 3600e3;

test("parses the Kıb-Tek account page", () => {
  assert.deepEqual(parseAccountPage(page), { accountNumber: "00381584", prepaid: true, active: true, balance: 371.02, warningLimit: 400 });
});

test("first reading has no usage yet", () => {
  const r = parseAccountPage(page);
  const a = analyse([], r, 10 * H);
  assert.equal(a.lastHourUsed, null);
  assert.match(buildReport(r, a, env).text, /First reading saved/);
});

test("usage, top-up and time left", () => {
  const now = 100 * H;
  const hist = [ { t: now - 3 * H, b: 380 }, { t: now - 2 * H, b: 376 }, { t: now - H, b: 500 } ];
  const a = analyse(hist, { balance: 497, warningLimit: 400 }, now);
  assert.equal(a.lastHourUsed, 3);
  assert.equal(a.used24h.used, 7); // 4 + 3, top-up ignored
  assert.ok(Math.abs(a.hoursLeft - 497 / (7 / 3)) < 0.01);
  const a2 = analyse([{ t: now - H, b: 300 }], { balance: 450, warningLimit: 400 }, now);
  assert.equal(a2.topUp, 150);
});

test("low balance is flagged", () => {
  const r = parseAccountPage(page);
  const rep = buildReport(r, analyse([], r), env);
  assert.equal(rep.low, true);
  assert.match(rep.text, /Time to top up/);
});
