// Reads one meter, stores the reading and sends whatever is due.
import { fetchAccount } from "./kibtek.js";
import { translator } from "./i18n.js";
import { analyse, buildReport, daysLeftText, deductionPush, forMeter, KEEP_HOURS, takenOff, usualDay, warningLevel } from "./report.js";
import { notify } from "./notify.js";
import { sendPush } from "./push.js";
import { botFor } from "./telegram.js";
import { analysePostpaid, BILL_DAYS, buildPostpaidReport, CUTOFF_TL, postpaidAlerts } from "./postpaid.js";
import { addReading, claimDue, getChanges, getPostpaid, getReadings, nextHour, saveStatus, scheduleNext, usersById } from "./store.js";

// Cloudflare's free plan allows 50 outside requests per run. A meter needs 2, up to 6 with
// retries, plus one message (two for the owner) and up to 5 devices to notify (MAX_DEVICES), so
// 4 meters every 5 minutes (48 an hour) always fits. That needs the owner to have only one meter in
// a run, which claimDue sees to.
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
  const reportDue = !postpaid && reportIsDue(env, now, st.lastReportAt) && (Boolean(user.is_owner) || (await wantsReports(env, user)));

  let reading;
  try {
    reading = await fetchAccount(meter.account, { type: meter.type });
  } catch (e) {
    const tell = user.is_owner && (reportDue || st.lastOk !== false);
    const t = translator(user.lang);
    const problem = { text: `❌ ${t("Electricity monitor could not read your account:")}\n${e.message}`, subject: `❌ ${t("Electricity monitor error")}`, low: true };
    const { sent } = tell ? await notify(env, user, await named(env, user, meter, problem)) : { sent: [] };
    await saveStatus(db, meter.id, {
      ...st, lastRunAt: iso, lastOk: false, lastError: e.message,
      ...(sent.length ? { lastSent: { at: iso, channels: sent, low: Boolean(st.lastLow), manual: false } } : {}),
      ...(sent.length && reportDue ? { lastReportAt: iso } : {}),
    });
    await scheduleNext(db, meter.id, Math.min(now + RETRY, nextRead(env, meter, now)));
    throw e;
  }

  await addReading(db, meter.id, now, reading, meter.type);
  if (postpaid) {
    await tellPostpaid(env, user, meter, reading, now);
    await scheduleNext(db, meter.id, nextRead(env, meter, now));
    return;
  }
  const low = reading.balance <= limitFor(meter, reading);
  const lowDue = low && !st.lastLow;
  // Warned at about three days left and again at one, whatever the TL level is. These wait for the
  // daytime, unless a low-balance alert goes out anyway and can carry them.
  const recent = await week(env, meter, now);
  const usual = usualDay(recent, zone(env), chargeTimes(meter));
  const daysLeft = reading.balance <= 0 ? 0 : usual ? reading.balance / usual : null;
  const before = st.daysWarned || 0, level = warningLevel(daysLeft, before);
  const worse = level > 0 && (!before || level < before);
  const daysDue = worse && (lowDue || isDaytime(env, now));
  const alertDue = lowDue || daysDue;
  // What was taken off since the last time we said so. Meters from before this existed start a day back.
  const toldTo = st.deductionsToldTo ?? now - 24 * 3600e3;
  const taken = takenOff(recent.filter((r) => r.t >= toldTo));
  let sent = [], errors = [];
  if (reportDue || alertDue) {
    const t = translator(user.lang);
    const r = await report(env, user, meter, reading, now, { usual, warn: daysDue ? daysLeftText(reading.balance, daysLeft, now, zone(env), t) : null });
    if (alertDue && taken) {
      r.push.body = `${t("Kıb-Tek took money off your balance.")} ${r.push.body}`;
      r.push.detail = `${t("{amount} taken off.", { amount: t.tl(taken) })} ${r.push.detail}`;
    }
    ({ sent, errors } = await notify(env, user, await named(env, user, meter, r), { push: alertDue, fallback: alertDue }));
  }
  if (errors.length) console.error(errors.join("\n"));
  // A low-balance notification already covers it, and a second one wouldn't fit in the requests BATCH counts on.
  let told = sent.includes("push");
  if (!alertDue && isDaytime(env, now)) told = !taken || (await tellDeduction(env, user, meter, taken, reading.balance));
  await saveStatus(db, meter.id, {
    ...st, lastRunAt: iso, lastOk: true, lastError: errors[0] || null, warningLimit: reading.warningLimit,
    // An alert that couldn't be sent stays unmarked, so the next reading tries again.
    lastLow: low && (Boolean(st.lastLow) || sent.length > 0),
    ...(sent.length ? { lastSent: { at: iso, channels: sent, low, manual: false } } : {}),
    ...(sent.length && reportDue ? { lastReportAt: iso } : {}),
    ...(sent.length && (low || daysDue) ? { lastLowAlertAt: iso } : {}),
    // Likewise: a warning nobody got is still due.
    daysWarned: worse && !(daysDue && sent.length) ? before : level,
    deductionsToldTo: told ? now : toldTo,
  });
  await scheduleNext(db, meter.id, nextRead(env, meter, now));
}

// Only to the person's devices: Telegram and email would get one every day. False if every
// device failed, so the next reading tries again; with no devices there's nothing to retry.
async function tellDeduction(env, user, meter, taken, balance) {
  try {
    const { sent, errors } = await sendPush(env, user, (await named(env, user, meter, { push: deductionPush(taken, balance, translator(user.lang)) })).push);
    if (errors.length) console.error(errors.join("\n"));
    return sent > 0 || !errors.length;
  } catch (e) { console.error(e.message); return false; }
}

// Sends each new bill, payment, reminder or meter change once.
async function tellPostpaid(env, user, meter, reading, now) {
  const st = meter.status;
  const iso = new Date(now).toISOString();
  const readings = await getPostpaid(env.DB, meter.id);
  const a = analysePostpaid(readings, now);
  const seen = st.alerted || [];
  const fresh = postpaidAlerts(a, now).filter((x) => !seen.includes(x.key));
  const r = buildPostpaidReport(reading, a, fresh, env, new Date(now), translator(user.lang));
  const { sent, errors } = fresh.length ? await notify(env, user, await named(env, user, meter, r), { push: true, fallback: true }) : { sent: [], errors: [] };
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
export async function skipOldAlerts(db, meter, now) {
  const alerted = postpaidAlerts(analysePostpaid(await getPostpaid(db, meter.id), now), now).map((x) => x.key);
  await saveStatus(db, meter.id, { ...meter.status, alerted });
}

// Someone with one meter doesn't need to be told which one a message is about.
async function named(env, user, meter, r) {
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM meters WHERE user_id = ? AND active = 1").bind(meter.user_id).first();
  return n > 1 ? forMeter(r, meter, translator(user.lang)) : r;
}

export const limitFor = (meter, reading) => meter.low_limit ?? reading.warningLimit;

const zone = (env) => env.TIMEZONE || "Europe/Athens";
const chargeTimes = (meter) => meter.corrections.chargeAt.map((t) => Date.parse(t));
// Nine days of readings: the week, plus the update before it.
const week = (env, meter, now) => getReadings(env.DB, meter.id, now - 9 * 24 * 3600e3);

async function report(env, user, meter, reading, now, { usual, warn = null } = {}) {
  const t = translator(user.lang);
  if (meter.type === "postpaid") {
    const latest = { t: now, due: reading.due, active: reading.active };
    return buildPostpaidReport(reading, analysePostpaid([...(await getPostpaid(env.DB, meter.id)), latest], now), [], env, new Date(now), t);
  }
  const history = await getReadings(env.DB, meter.id, now - KEEP_HOURS * 3600e3);
  const a = analyse(history.filter((r) => r.t !== now), reading, now, chargeTimes(meter));
  if (usual === undefined) usual = usualDay(await week(env, meter, now), zone(env), chargeTimes(meter));
  if (usual) a.hoursLeft = Math.max(0, reading.balance / usual) * 24; // the same estimate as the app and the warnings
  return buildReport(reading, a, { ...env, LOW_BALANCE_TL: limitFor(meter, reading) }, new Date(now), t, warn);
}

// "Send a report now" in the app: reads the meter now and sends it, without adding to the history.
export async function sendReport(env, user, meter, now = Date.now()) {
  const reading = await fetchAccount(meter.account, { type: meter.type });
  const r = await report(env, user, meter, reading, now);
  const { sent, errors } = await notify(env, user, await named(env, user, meter, r), { fallback: true });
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

const localHour = (env, t) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: env.TIMEZONE || "Europe/Athens", hour: "2-digit", hourCycle: "h23" }).format(new Date(t)));
const localDay = (env, t) => new Intl.DateTimeFormat("en-CA", { timeZone: env.TIMEZONE || "Europe/Athens" }).format(new Date(t));

// Kıb-Tek posts one update a night (usually by 3 AM), so the report goes out once a day at
// REPORT_HOUR local time (9 by default). If that read fails it's tried again for up to 6 hours,
// then skipped until the next day.
export function reportIsDue(env, now, lastReportAt) {
  const at = Number(env.REPORT_HOUR ?? 9), h = localHour(env, now);
  if (h < at || h >= at + 6) return false;
  const last = Date.parse(lastReportAt || 0) || 0;
  return !(localDay(env, last) === localDay(env, now) && localHour(env, last) >= at);
}

// Kıb-Tek takes money off at night, so people hear about it from REPORT_HOUR on, and never after 10 PM.
function isDaytime(env, now) {
  const h = localHour(env, now);
  return h >= Number(env.REPORT_HOUR ?? 9) && h < 22;
}

// Prepaid balances change once a night, so they're read every READ_EVERY_HOURS hours (3 by
// default) on local hours 00, 03, 06, 09 … so a read lands at the report hour. Postpaid
// meters stay hourly so power cuts and new bills are noticed quickly.
export function nextRead(env, meter, now) {
  if (meter.type === "postpaid") return nextHour(now);
  const every = Math.max(1, Number(env.READ_EVERY_HOURS) || 3);
  let t = nextHour(now);
  for (let i = 0; i < 24 && localHour(env, t) % every !== 0; i++) t += 3600e3;
  return t;
}

// One line per meter for the app's list.
export function summary(m) {
  const limit = m.low_limit ?? m.status.warningLimit ?? null;
  return {
    id: m.id, account: m.account, type: m.type, name: m.name, amount: m.latest,
    low: m.type !== "postpaid" && m.latest !== null && limit !== null && m.latest <= limit,
  };
}

// What the app's screens need for one meter.
export async function history(env, user, meter, hours = KEEP_HOURS) {
  if (meter.type === "postpaid") return postpaidHistory(env, meter);
  const from = Date.now() - hours * 3600e3;
  const readings = (await getReadings(env.DB, meter.id, from)).map((r) => ({ time: new Date(r.t).toISOString(), balance: r.b }));
  return {
    account: meter.account,
    type: meter.type,
    lowBalanceTl: meter.low_limit ?? meter.status.warningLimit ?? null,
    status: meter.status,
    latest: readings[readings.length - 1] || null,
    readings,
    // Balance changes from before those, as [time, balance] to keep it small. For the monthly view.
    ...(hours === KEEP_HOURS ? { older: await getChanges(env.DB, meter.id, from) } : {}),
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
