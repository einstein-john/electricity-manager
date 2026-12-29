// Reads one meter, stores the reading and sends whatever is due.
import { fetchAccount } from "./kibtek.js";
import { analyse, buildReport, KEEP_HOURS } from "./report.js";
import { notify } from "./notify.js";
import { botFor } from "./telegram.js";
import { analysePostpaid, BILL_DAYS, buildPostpaidReport, CUTOFF_TL, postpaidAlerts } from "./postpaid.js";
import { activeMeter, addReading, claimDue, getPostpaid, getReadings, nextHour, saveStatus, scheduleNext, usersById } from "./store.js";

// Cloudflare's free plan allows 50 outside requests per run. A meter needs 2, up to 6 with
// retries, plus one message (two for the owner) and up to 5 devices to notify (MAX_DEVICES), so
// 4 meters every 5 minutes (48 an hour) always fits.
export const BATCH = 4;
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
  // Only the owner gets "can't read the meter" messages. Routine reports go to the owner, and to
  // people who asked for them on their own Telegram bot; never by email, which would use up the
  // daily allowance that sign-ins need.
  const postpaid = meter.type === "postpaid"; // only hears from us when something happens
  const reportDue = !postpaid && isReportHour(env, new Date(now)) && now - (Date.parse(st.lastReportAt || 0) || 0) > 50 * 60e3 && (Boolean(user.is_owner) || (await wantsReports(env, user)));

  let reading;
  try {
    reading = await fetchAccount(meter.account, { type: meter.type });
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

  await addReading(db, meter.id, now, reading, meter.type);
  if (postpaid) {
    await tellPostpaid(env, user, meter, reading, now);
    await scheduleNext(db, meter.id, nextHour(now));
    return;
  }
  const low = reading.balance <= limitFor(meter, reading);
  const alertDue = low && !st.lastLow;
  let sent = [], errors = [];
  if (reportDue || alertDue) ({ sent, errors } = await notify(env, user, await report(env, meter, reading, now), { push: alertDue, fallback: alertDue }));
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

// Sends each new bill, payment, reminder or meter change once.
async function tellPostpaid(env, user, meter, reading, now) {
  const st = meter.status;
  const iso = new Date(now).toISOString();
  const readings = await getPostpaid(env.DB, meter.id);
  const a = analysePostpaid(readings, now);
  const seen = st.alerted || [];
  const fresh = postpaidAlerts(a, now).filter((x) => !seen.includes(x.key));
  const r = buildPostpaidReport(reading, a, fresh, env, new Date(now));
  const { sent, errors } = fresh.length ? await notify(env, user, r, { push: true, fallback: true }) : { sent: [], errors: [] };
  if (errors.length) console.error(errors.join("\n"));
  // Sent alerts stay marked while their reading is kept, even if Kıb-Tek hides the amount for a
  // while. Ones that couldn't be sent stay unmarked, so the next reading tries again.
  const kept = seen.filter((k) => readings.some((x) => k.endsWith(`:${x.t}`)));
  await saveStatus(env.DB, meter.id, {
    ...st, lastRunAt: iso, lastOk: true, lastError: errors[0] || null,
    alerted: [...kept, ...(sent.length ? fresh.map((x) => x.key) : [])],
    ...(sent.length ? { lastSent: { at: iso, channels: sent, low: r.low, manual: false }, lastAlertAt: iso } : {}),
  });
}

// For a postpaid account that was just added: what's already there shows in the app, so it isn't
// also sent as news. That matters when someone switches back to an account with old bills.
export async function skipOldAlerts(db, user, now) {
  const meter = await activeMeter(db, user.id);
  const alerted = postpaidAlerts(analysePostpaid(await getPostpaid(db, meter.id), now), now).map((x) => x.key);
  await saveStatus(db, meter.id, { ...meter.status, alerted });
}

export const limitFor = (meter, reading) => meter.low_limit ?? reading.warningLimit;

async function report(env, meter, reading, now) {
  if (meter.type === "postpaid") {
    const latest = { t: now, due: reading.due, active: reading.active };
    return buildPostpaidReport(reading, analysePostpaid([...(await getPostpaid(env.DB, meter.id)), latest], now), [], env, new Date(now));
  }
  const history = await getReadings(env.DB, meter.id, now - KEEP_HOURS * 3600e3);
  const a = analyse(history.filter((r) => r.t !== now), reading, now, meter.corrections.chargeAt.map((t) => Date.parse(t)));
  return buildReport(reading, a, { ...env, LOW_BALANCE_TL: limitFor(meter, reading) }, new Date(now));
}

// "Send report" in the app: reads the meter now and sends it, without adding to the history.
export async function sendReport(env, user, meter, now = Date.now()) {
  const reading = await fetchAccount(meter.account, { type: meter.type });
  const r = await report(env, meter, reading, now);
  const { sent, errors } = await notify(env, user, r, { fallback: true });
  if (sent.length) {
    const at = new Date(now).toISOString();
    await saveStatus(env.DB, meter.id, { ...meter.status, lastSent: { at, channels: sent, low: r.low, manual: true }, ...(r.low && meter.type !== "postpaid" ? { lastLowAlertAt: at } : {}) });
  }
  return { reading, sent, errors };
}

async function wantsReports(env, user) {
  const bot = await botFor(env, user);
  return Boolean(bot?.chat_id && bot.reports);
}

// True on local hours 00, 06, 12, 18 (for the default of 6) in TIMEZONE.
export function isReportHour(env, now = new Date()) {
  const every = Math.max(1, Number(env.REPORT_EVERY_HOURS) || 6);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: env.TIMEZONE || "Europe/Athens", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour % every === 0;
}

// What the app's screens need for one meter.
export async function history(env, user, meter, hours = KEEP_HOURS) {
  if (meter.type === "postpaid") return postpaidHistory(env, meter);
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

async function postpaidHistory(env, meter) {
  const a = analysePostpaid(await getPostpaid(env.DB, meter.id));
  const { alerted, ...status } = meter.status;
  const iso = (t) => (t === null ? null : new Date(t).toISOString());
  return {
    account: meter.account,
    type: meter.type,
    status,
    due: a.due, lastDue: a.lastDue, active: a.active, overdue: a.overdue, nextDueBy: iso(a.nextDueBy),
    billDays: BILL_DAYS, cutoffTl: CUTOFF_TL,
    open: a.open.map((b) => ({ seen: iso(b.t), amount: b.amount, left: b.left, dueBy: iso(b.dueBy) })),
    events: a.events.map((e) => ({ time: iso(e.t), kind: e.kind, amount: e.amount ?? null })),
  };
}
