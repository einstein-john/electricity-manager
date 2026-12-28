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
  assert.equal(w.topUpTotal, 350.00); // 900 paid, 400.00 cleared the negative balance
  assert.equal(w.paidTotal, 900);
  assert.equal(w.creditTotal, 20.00);
  assert.equal(d.topUps.length, 1);
  assert.deepEqual(d.adjustments.map((a) => a.kind), ["credit", "charge"]);
});

test("user corrections: extra charge, off-book payment, unknown days", () => {
  const base = Date.parse("2026-12-21T12:00:00Z"), H3 = 3600e3;
  const at3 = (h) => new Date(base + h * H3).toISOString();
  const rs = [[0, 250.75], [17, 200.00], [20, -400.00], [29, 350.00], [36, 370.00], [60, 362.00]].map(([h, b]) => ({ time: at3(h), balance: b }));
  const now = base + 62 * H3;
  const d = derive({ timezone: "Europe/Istanbul", readings: rs }, now, { chargeAt: [at3(17)], payments: [{ time: at3(0), paid 1000, cleared: 700 }] });
  const w = period(d, "week", now);
  assert.equal(w.chargeTotal, 700.00);
  assert.equal(w.total, 8.03);
  assert.equal(w.avg, 8.03);
  assert.equal(w.topUpTotal, 650.00); assert.equal(w.paidTotal, 2300);
  assert.ok(w.unknownDays >= 2);
});

test("since-last-top-up ledger adds up to the balance", () => {
  const base = Date.parse("2026-12-22T00:00:00Z"), H4 = 3600e3;
  const at4 = (h) => new Date(base + h * H4).toISOString();
  const rs = [[0, -400.00], [5, 350.00], [24, 370.00], [48, 362.00], [72, 385.00], [96, 366.00], [120, 350]].map(([h, b]) => ({ time: at4(h), balance: b }));
  const l = derive({ readings: rs }, base + 121 * H4).sinceTopUp;
  assert.deepEqual([l.start, l.credits, l.available, l.used, l.balance, l.matches], [350.00, 43.00, 393, 46.1, 350, true]);
  assert.equal(l.cleared, 400.00);
});

test("week total includes balance gone before a cut-off, and closes to the balance", () => {
  const base = Date.parse("2026-12-21T12:00:00Z"), H5 = 3600e3;
  const at5 = (h) => new Date(base + h * H5).toISOString();
  const rs = [[1, 250.75], [17, 200.00], [20, -400.00], [29, 350.00], [36, 370.00], [60, 362.00]].map(([h, b]) => ({ time: at5(h), balance: b }));
  const now = base + 62 * H5;
  const d = derive({ readings: rs }, now, { chargeAt: [at5(17)], payments: [{ time: at5(0), paid 1000, cleared: 700 }] });
  const w = period(d, "week", now);
  assert.equal(w.total, 8.03);
  assert.equal(w.gone, 376);
  assert.equal(Math.round((w.topUpTotal + w.creditTotal - w.out) * 100) / 100, 362.00);
});

test("a morning update's usage belongs to the day before; today is pending", () => {
  const rs = [["2026-12-23T12:00:00Z", 420], ["2026-12-24T00:00:30Z", 410], ["2026-12-24T12:00:00Z", 410], ["2026-12-25T00:00:30Z", 395], ["2026-12-25T09:00:00Z", 395]]
    .map(([time, balance]) => ({ time, balance }));
  const now = Date.parse("2026-12-25T10:00:00Z");
  const d = derive({ timezone: "Europe/Istanbul", readings: rs }, now);
  const w = period(d, "week", now);
  const by = Object.fromEntries(w.bars.map((b) => [b.key, b]));
  assert.equal(by["2026-12-23"].unknown, true);   // first monitored day
  assert.equal(by["2026-12-24"].value, 15);       // taken off the morning of Dec 25
  assert.equal(by["2026-12-25"].pending, true);   // not known until tomorrow
  assert.equal(d.yesterday, 15);
  assert.equal(w.other, 0);
});
