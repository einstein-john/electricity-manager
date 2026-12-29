// The account shown on the sample screen before sign-in. Every number here is made up.
import { dayKey } from "./derive.js";

const DAY = 24 * 3600e3;
const TIMEZONE = "Europe/Athens";
const DAILY = [41.2, 36.8, 44.5, 39.1, 52.4, 47.9, 35.6, 40.3]; // TL a day, oldest first
const NOW = 318.4, LIMIT = 150;

// Kıb-Tek takes each day's use off early the next morning, so there's one reading per morning,
// always relative to today: the sample never looks out of date.
export function sampleData(now = Date.now()) {
  const morning = Date.parse(`${dayKey(now, TIMEZONE)}T01:30:00Z`); // 03:30 or 04:30 there
  const last = morning <= now ? morning : morning - DAY;
  let balance = NOW;
  const readings = [{ time: new Date(last).toISOString(), balance }];
  for (let i = 1; i <= DAILY.length; i++) {
    balance = Math.round((balance + DAILY[DAILY.length - i]) * 100) / 100;
    readings.unshift({ time: new Date(last - i * DAY).toISOString(), balance });
  }
  return { account: "", type: "prepaid", timezone: TIMEZONE, lowBalanceTl: LIMIT, status: { lastOk: true }, readings };
}
