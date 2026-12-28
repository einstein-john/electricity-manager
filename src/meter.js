// Reads one meter, stores the reading and sends whatever is due.
import { fetchAccount } from "./kibtek.js";
import { analyse, buildReport, KEEP_HOURS } from "./report.js";
import { notify } from "./notify.js";
import { addReading, claimDue, getReadings, nextHour, saveStatus, scheduleNext, usersById } from "./store.js";

// Cloudflare's free plan allows 50 outside requests per run. A meter needs 2, up to 6 with
// retries, plus a message or two, so 6 meters every 5 minutes (72 an hour) always fits.
export const BATCH = 6;
const RETRY = 20 * 60e3;

export async function readDue(env, now) {
  const meters = await claimDue(env.DB, now, BATCH);
  const users = await usersById(env.DB, meters.map((m) => m.user_id));
  const done = await Promise.allSettled(meters.map((m) => readMeter(env, users.get(m.user_id), m, now)));
  for (const r of done) if (r.status === "rejected") console.error(r.reason?.message || r.reason);
}

async function readMeter(env, user, meter, now) {
  const db = env.DB;
  const st = meter.status;
  const iso = new Date(now).toISOString();
  // Only the owner gets routine reports and "can't read the meter" messages. Everyone else hears
  // from us when the balance is low, which also saves the daily email allowance for sign-ins.
  const reportDue = Boolean(user.is_owner) && isReportHour(env, new Date(now)) && now - (Date.parse(st.lastReportAt || 0) || 0) > 50 * 60e3;

  let reading;
  try {
    reading = await fetchAccount(meter.account);
  } catch (e) {
    const tell = user.is_owner && (reportDue || st.lastOk !== false);
    const report = { text: `❌ Electricity monitor could not read your account:\n${e.message}`, subject: "❌ Electricity monitor error", low: true };
    const { sent } = tell ? await notify(env, user, report) : { sent: [] };
    await saveStatus(db, meter.id, {
      ...st, lastRunAt: iso, lastOk: false, lastError: e.message,
      ...(sent.length ? { lastSent: { at: iso, channels: sent, low: Boolean(st.lastLow), manual: false } } : {}),
      ...(sent.length && reportDue ? { lastReportAt: iso } : {}),
    });
    await scheduleNext(db, meter.id, Math.min(now + RETRY, nextHour(now)));
    throw e;
  }

  await addReading(db, meter.id, now, reading);
  const low = reading.balance <= limitFor(meter, reading);
  const alertDue = low && !st.lastLow;
  let sent = [], errors = [];
  if (reportDue || alertDue) ({ sent, errors } = await notify(env, user, await report(env, meter, reading, now)));
  if (errors.length) console.error(errors.join("\n"));
  await saveStatus(db, meter.id, {
    ...st, lastRunAt: iso, lastOk: true, lastError: errors[0] || null, warningLimit: reading.warningLimit,
    // An alert that couldn't be sent stays unmarked, so the next reading tries again.
    lastLow: low && (Boolean(st.lastLow) || sent.length > 0),
    ...(sent.length ? { lastSent: { at: iso, channels: sent, low, manual: false } } : {}),
    ...(sent.length && reportDue ? { lastReportAt: iso } : {}),
    ...(sent.length && low ? { lastLowAlertAt: iso } : {}),
  });
  await scheduleNext(db, meter.id, nextHour(now));
}

export const limitFor = (meter, reading) => meter.low_limit ?? reading.warningLimit;

async function report(env, meter, reading, now) {
  const history = await getReadings(env.DB, meter.id, now - KEEP_HOURS * 3600e3);
  const a = analyse(history.filter((r) => r.t !== now), reading, now, meter.corrections.chargeAt.map((t) => Date.parse(t)));
  return buildReport(reading, a, { ...env, LOW_BALANCE_TL: limitFor(meter, reading) }, new Date(now));
}

// "Send report" in the app: reads the meter now and sends it, without adding to the history.
export async function sendReport(env, user, meter, now = Date.now()) {
  const reading = await fetchAccount(meter.account);
  const r = await report(env, meter, reading, now);
  const { sent, errors } = await notify(env, user, r);
  if (sent.length) {
    const at = new Date(now).toISOString();
    await saveStatus(env.DB, meter.id, { ...meter.status, lastSent: { at, channels: sent, low: r.low, manual: true }, ...(r.low ? { lastLowAlertAt: at } : {}) });
  }
  return { reading, sent, errors };
}

// True on local hours 00, 06, 12, 18 (for the default of 6) in TIMEZONE.
export function isReportHour(env, now = new Date()) {
  const every = Math.max(1, Number(env.REPORT_EVERY_HOURS) || 6);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: env.TIMEZONE || "Europe/Athens", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour % every === 0;
}

// What the app's screens need for one meter.
export async function history(env, user, meter, hours = KEEP_HOURS) {
  const readings = (await getReadings(env.DB, meter.id, Date.now() - hours * 3600e3)).map((r) => ({ time: new Date(r.t).toISOString(), balance: r.b }));
  return {
    account: meter.account,
    type: meter.type,
    lowBalanceTl: meter.low_limit ?? meter.status.warningLimit ?? null,
    status: meter.status,
    latest: readings[readings.length - 1] || null,
    readings,
    corrections: meter.corrections,
  };
}
