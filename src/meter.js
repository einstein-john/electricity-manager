// Reads one meter, stores the reading and sends whatever is due.
import { fetchAccount } from "./kibtek.js";
import { translator } from "./i18n.js";
import { analyse, buildReport, daysLeftText, deductionPush, forMeter, KEEP_HOURS, takenOff, usualDay, warningLevel } from "./report.js";
import { notify } from "./notify.js";
import { sendPush } from "./push.js";
import { botFor } from "./telegram.js";
import { parse } from "./util.js";
import { analysePostpaid, BILL_DAYS, buildPostpaidReport, CUTOFF_TL, postpaidAlerts } from "./postpaid.js";
import { addReading, claimDue, claimWaiting, countMeters, getChanges, getPostpaid, getReadings, nextHour, peopleOf, personWrite, queue, saveSent, saveStatus, scheduleNext, sentWaiting, stillFollows, stillManages, stillWaiting, usersById } from "./store.js";

// Cloudflare's free plan allows 50 outside requests per run. A meter needs 2, up to 6 with
// retries, plus one message (two for the owner) and up to 5 devices to notify (MAX_DEVICES), so
// 4 meters every 5 minutes (48 an hour) always fits. That needs the owner to have only one meter in
// a run, which claimDue sees to.
//
// A run only tells the manager of a shared meter about it. Messages to the others wait in the outbox
// table and are sent with the requests that are left, up to 7 for each (the same message, and one more
// for the owner). Up to WAITING go first, so readings can't hold them up, and fewer meters are read then.
export const BATCH = 4;
const WAITING = 3;
const REQUESTS = 49, PER_METER = 12, PER_MESSAGE = 7; // 49: the owner's extra message is already taken off
const RETRY = 20 * 60e3;

export async function readDue(env, now) {
  const db = env.DB;
  let left = REQUESTS - PER_MESSAGE * (await sendWaiting(env, now, WAITING));
  const meters = await claimDue(db, now, Math.min(BATCH, Math.floor(left / PER_METER)));
  left -= PER_METER * meters.length;
  const [users, people] = await Promise.all([usersById(db, meters.map((m) => m.user_id)), peopleOf(db, meters.map((m) => m.id))]);
  const done = await Promise.allSettled(meters.map((m) => {
    const others = (people.get(m.id) || []).filter((p) => p.user_id !== m.user_id);
    return readMeter(env, users.get(m.user_id), { ...m, others, shared: others.length > 0 }, now);
  }));
  for (const r of done) if (r.status === "rejected") console.error(r.reason?.message || r.reason);
  // Usually there's room to tell the others straight away.
  await sendWaiting(env, now, Math.min(WAITING, Math.floor(left / PER_MESSAGE)));
}

// Sends what waits for people in apartments, and returns how many messages it took on.
async function sendWaiting(env, now, limit) {
  if (limit < 1) return 0;
  const waiting = await claimWaiting(env.DB, now, limit);
  const users = await usersById(env.DB, [...new Set(waiting.map((w) => w.user_id))]);
  const done = await Promise.allSettled(waiting.map(async ({ id, user_id, meter_id, message: m }) => {
    const user = users.get(user_id);
    if (!user) return sentWaiting(env.DB, id);
    if (!(await stillWaiting(env.DB, id))) return; // they left in the meantime
    const { sent, errors } = m.pushOnly ? await sendPush(env, user, m.push) : await notify(env, user, m, { push: m.alert, fallback: m.alert });
    if (errors.length) console.error(errors.join("\n"));
    if (m.pushOnly ? !sent && errors.length : !sent.length) return; // tried again later
    await sentWaiting(env.DB, id);
    if (m.pushOnly || m.notice) return;
    const at = new Date(now).toISOString();
    await saveSent(env.DB, meter_id, user_id, { lastSent: { at, channels: sent, low: m.low, manual: false }, ...(m.mark ? { [m.mark]: at } : {}) });
  }));
  for (const r of done) if (r.status === "rejected") console.error(r.reason?.message || r.reason);
  return waiting.length;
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
  // Handed over or dropped while Kıb-Tek was answering: nothing goes to who managed it before. The next
  // run reads it for the new manager.
  if (!(await stillManages(db, meter.id, user.id))) return scheduleNext(db, meter.id, now);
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
  const write = async (to, alert, amount) => { // the message for one person, in their language
    const t = translator(to.lang);
    const r = await report(env, to, meter, reading, now, { usual, warn: alert && daysDue ? daysLeftText(reading.balance, daysLeft, now, zone(env), t) : null });
    if (alert && amount) {
      r.push.body = `${t("Kıb-Tek took money off your balance.")} ${r.push.body}`;
      r.push.detail = `${t("{amount} taken off.", { amount: t.tl(amount) })} ${r.push.detail}`;
    }
    return named(env, to, meter, r);
  };
  let sent = [], errors = [];
  if (reportDue || alertDue) ({ sent, errors } = await notify(env, user, await write(user, alertDue, taken), { push: alertDue, fallback: alertDue }));
  if (errors.length) console.error(errors.join("\n"));

  // Everyone else in the apartment. Only the manager's own message decides whether an alert is still due,
  // so `others.alert` remembers which one is already on its way to them: a repeat for the manager
  // isn't repeated for them. `others.toldTo` is their deductionsToldTo. The messages are saved together
  // with that, so nobody's can get lost or come twice.
  async function tellOthers({ alertDue, pending, key }) {
    const before = st.others || {}, fresh = alertDue && key !== before.alert;
    const since = before.toldTo ?? toldTo, off = takenOff(recent.filter((r) => r.t >= since)), day = isDaytime(env, now);
    const work = [];
    for (const p of meter.others) {
      const them = { ...p, id: p.user_id };
      const daily = reportIsDue(env, now, parse(p.status).lastReportAt) && (Boolean(p.is_owner) || (await wantsReports(env, them)));
      if (fresh || daily) work.push(queue(db, them.id, meter.id, { ...(await write(them, fresh, off)), alert: fresh, ...(fresh ? { mark: "lastLowAlertAt" } : {}) }, now));
      if (!alertDue && day && off) work.push(queue(db, them.id, meter.id, { pushOnly: true, ...(await named(env, them, meter, { push: deductionPush(off, reading.balance, translator(them.lang)) })) }, now));
      if (daily) work.push(personWrite(db, meter.id, them.id, { lastReportAt: iso }));
    }
    return { work, others: { alert: pending ? (alertDue ? key : before.alert) : undefined, toldTo: fresh || (!alertDue && day) ? now : since } };
  }
  // A low-balance notification already covers it, and a second one wouldn't fit in the requests BATCH counts on.
  let told = sent.includes("push");
  if (!alertDue && isDaytime(env, now)) told = !taken || (await tellDeduction(env, user, meter, taken, reading.balance));
  const { work, others } = meter.shared ? await tellOthers({ alertDue, pending: (lowDue || worse) && !sent.length, key: `${lowDue ? "low" : ""}:${daysDue ? level : ""}` }) : {};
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
    others,
  }, work);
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
  const keep = (keys) => keys.filter((k) => readings.some((x) => k.endsWith(`:${x.t}`)));
  const kept = keep(seen);
  // The others in the apartment are told once, also when the manager's message has to be sent again.
  let others;
  const work = [];
  if (meter.shared) {
    const known = st.others?.alerted || seen, news = postpaidAlerts(a, now).filter((x) => !known.includes(x.key));
    for (const p of news.length ? meter.others : []) {
      const them = { ...p, id: p.user_id }, m = buildPostpaidReport(reading, a, news, env, new Date(now), translator(p.lang));
      work.push(queue(env.DB, them.id, meter.id, { ...(await named(env, them, meter, m)), alert: true, mark: "lastAlertAt" }, now));
    }
    others = { alerted: [...keep(known), ...news.map((x) => x.key)] };
  }
  await saveStatus(env.DB, meter.id, {
    ...st, lastRunAt: iso, lastOk: true, lastError: errors[0] || null,
    alerted: [...kept, ...(sent.length ? fresh.map((x) => x.key) : [])], others,
    ...(sent.length ? { lastSent: { at: iso, channels: sent, low: r.low, manual: false }, lastAlertAt: iso } : {}),
  }, work);
}

// For a postpaid account that was just added: what's already there shows in the app, so it isn't
// also sent as news. That matters when someone switches back to an account with old bills.
export async function skipOldAlerts(db, meter, now) {
  const alerted = postpaidAlerts(analysePostpaid(await getPostpaid(db, meter.id), now), now).map((x) => x.key);
  await saveStatus(db, meter.id, { ...meter.status, alerted, others: undefined }); // the others start from the same list
}

// Someone with one meter doesn't need to be told which one a message is about, unless they share it.
async function named(env, user, meter, r) {
  return meter.shared || (await countMeters(env.DB, user.id)) > 1 ? forMeter(r, meter, translator(user.lang)) : r;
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

// "Send a report now" in the app: reads the meter now and sends it to whoever asked, without adding to
// the history. Null if they stopped following it while Kıb-Tek was answering.
export async function sendReport(env, user, meter, now = Date.now()) {
  const reading = await fetchAccount(meter.account, { type: meter.type });
  if (!(await stillFollows(env.DB, meter.id, user.id))) return null;
  const r = await report(env, user, meter, reading, now);
  const { sent, errors } = await notify(env, user, await named(env, user, meter, r), { fallback: true });
  if (sent.length) {
    const at = new Date(now).toISOString();
    const what = { lastSent: { at, channels: sent, low: r.low, manual: true }, ...(r.low && meter.type !== "postpaid" ? { lastLowAlertAt: at } : {}) };
    await saveSent(env.DB, meter.id, user.id, what);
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
    manager: m.manager, shared: m.shared, people: m.people,
  };
}

// The meter's state as this person should see it: when they were last sent something, not when the
// manager was, and no problems with the manager's own bot or email.
function statusFor({ status: { others, alerted, ...st }, mine, manager }) {
  if (manager !== false) return st;
  return { ...st, lastError: st.lastOk === false ? st.lastError : null, lastSent: mine.lastSent, lastLowAlertAt: mine.lastLowAlertAt, lastAlertAt: mine.lastAlertAt, lastReportAt: mine.lastReportAt };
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
    status: statusFor(meter),
    latest: readings[readings.length - 1] || null,
    readings,
    // Balance changes from before those, as [time, balance] to keep it small. For the monthly view.
    ...(hours === KEEP_HOURS ? { older: await getChanges(env.DB, meter.id, from) } : {}),
    corrections: meter.corrections,
  };
}

async function postpaidHistory(env, meter) {
  const a = analysePostpaid(await getPostpaid(env.DB, meter.id));
  const iso = (t) => (t === null ? null : new Date(t).toISOString());
  return {
    account: meter.account,
    type: meter.type,
    status: statusFor(meter),
    due: a.due, lastDue: a.lastDue, active: a.active, overdue: a.overdue, nextDueBy: iso(a.nextDueBy),
    billDays: BILL_DAYS, cutoffTl: CUTOFF_TL,
    open: a.open.map((b) => ({ seen: iso(b.t), amount: b.amount, left: b.left, dueBy: iso(b.dueBy) })),
    events: a.events.map((e) => ({ time: iso(e.t), kind: e.kind, amount: e.amount ?? null })),
  };
}
