import test from "node:test";
import assert from "node:assert/strict";
import { derive, period } from "./derive.js";
import { sampleData } from "./sample.js";

test("the sample screen is complete at any hour and in both halves of the year", () => {
  for (const day of ["2027-01-05", "2027-07-05", "2027-03-28", "2027-10-31"]) {
    for (let h = 0; h < 24; h++) {
      const now = Date.parse(`${day}T${String(h).padStart(2, "0")}:10:00Z`);
      const d = derive(sampleData(now), now), week = period(d, "week", now);
      assert.equal(d.latest.balance, 318.4);
      assert.ok(Date.parse(d.latest.time) <= now);
      assert.ok(week.bars.filter((b) => b.value > 0).length >= 5, `${day} ${h}:10`);
      assert.equal(week.unknownDays, 0, `${day} ${h}:10`);
    }
  }
});
