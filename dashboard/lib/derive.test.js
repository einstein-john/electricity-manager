import test from "node:test";
import assert from "node:assert/strict";
import { derive, period, fmtLeft } from "./derive.js";

const H = 3600e3;
const now = Date.parse("2026-12-21T15:30:00Z");
const at = (h) => new Date(now - h * H).toISOString();
const data = {
  timezone: "Europe/Istanbul", lowBalanceTl: 200,
  readings: [
    { time: at(5), balance: 300 }, { time: at(4), balance: 298 }, { time: at(3), balance: 450 },
    { time: at(2), balance: 447 }, { time: at(1), balance: 445.5 }, { time: at(0.4), balance: 444 },
  ],
};

test("derives balance, usage and top-ups", () => {
  const d = derive(data, now);
  assert.equal(d.latest.balance, 444);
  assert.equal(d.lastHour, 1.5);
  assert.equal(d.topUps.length, 1);
  assert.equal(d.topUps[0].amount, 152);
  assert.equal(d.hourly24.length, 24);
  assert.ok(d.hoursLeft > 100);
  assert.equal(fmtLeft(d.hoursLeft), `~${Math.round(d.hoursLeft / 24)}d`);
});

test("periods sum usage and ignore top-ups", () => {
  const d = derive(data, now);
  const day = period(d, "day", now);
  assert.equal(day.total, 8); // 2 + 3 + 1.5 + 1.5
  assert.equal(day.topUpTotal, 152);
  assert.equal(period(d, "week", now).bars.length, 7);
  assert.equal(period(d, "month", now).bars.length, 30);
});

test("empty history is safe", () => {
  const d = derive({ readings: [] }, now);
  assert.equal(d.latest, null);
  assert.equal(period(d, "week", now).total, 0);
});

test("negative-balance charge isn't usage; small rises are credits", () => {
  const H2 = 3600e3, base = Date.parse("2026-12-22T00:00:00Z");
  const at2 = (h) => new Date(base + h * H2).toISOString();
  const data2 = { timezone: "Europe/Istanbul", readings: [
    { time: at2(0), balance: 200.00 }, { time: at2(3), balance: -400.00 }, { time: at2(12), balance: 350.00 },
    { time: at2(24), balance: 370.00 }, { time: at2(48), balance: 362.00 },
  ] };
  const d = derive(data2, base + 50 * H2);
  const w = period(d, "week", base + 50 * H2);
  assert.equal(w.total, 8.03);          // only the real drop
  assert.equal(w.chargeTotal, 600.00);
  assert.equal(w.topUpTotal, 900);
  assert.equal(w.creditTotal, 20.00);
  assert.equal(d.topUps.length, 1);
  assert.deepEqual(d.adjustments.map((a) => a.kind), ["credit", "charge"]);
});
