import { translator } from "./i18n.js";
import { round2 } from "./kibtek.js";

export const KEEP_HOURS = 24 * 35; // ~a month of every reading plus margin (for the dashboard)
export const KEEP_CHANGES_DAYS = 800; // older than that month, only the balance changes, for a bit over two years

// Adds a reading to the history and works out usage, top-ups and an estimate of time left.
// `chargeAt`: reading times (ms) whose drop the user said was a Kıb-Tek charge, not usage.
// They live in KV ("corrections"), not in the code.
export function analyse(history, reading, now = Date.now(), chargeAt = []) {
  const readings = [...history, { t: now, b: reading.balance }]
    .filter((r) => now - r.t <= KEEP_HOURS * 3600e3)
    .sort((a, b) => a.t - b.t);

  const prev = readings.length > 1 ? readings[readings.length - 2] : null;
  let lastHourUsed = null;
  let topUp = null;
  if (prev) {
    const diff = round2(prev.b - reading.balance);
    if (diff >= 0) lastHourUsed = reading.balance < 0 ? 0 : diff;
    else topUp = round2(-diff);
  }

  const used6h = usageSince(readings, now - 6 * 3600e3, chargeAt);
  const used24h = usageSince(readings, now - 24 * 3600e3, chargeAt);
  const used7d = usageSince(readings, now - 7 * 24 * 3600e3, chargeAt);

  // Average hourly burn over the last 24 h (falls back to whatever history we have).
  let hoursLeft = null;
  if (used24h.hours >= 1 && used24h.used > 0) {
    const perHour = used24h.used / used24h.hours;
    hoursLeft = reading.balance / perHour;
  }

  return { readings, lastHourUsed, topUp, used6h, used24h, used7d, hoursLeft };
}

// Sums balance drops between consecutive readings since `from`, ignoring rises. A drop that
// ends below zero is Kıb-Tek's negative-balance (cut-off) charge, not usage, so it's skipped.
function usageSince(readings, from, chargeAt = []) {
  const window = readings.filter((r) => r.t >= from);
  let used = 0;
  for (let i = 1; i < window.length; i++) {
    const d = window[i - 1].b - window[i].b;
    if (d > 0 && window[i].b >= 0 && !chargeAt.includes(window[i].t)) used += d;
  }
  const hours = window.length > 1 ? (window[window.length - 1].t - window[0].t) / 3600e3 : 0;
  return { used: round2(used), hours: round2(hours) };
}

// What Kıb-Tek took off between readings, usage and charges alike. Rises don't cancel it out.
export function takenOff(readings) {
  let sum = 0;
  for (let i = 1; i < readings.length; i++) sum += Math.max(0, readings[i - 1].b - readings[i].b);
  return round2(sum);
}

export const deductionPush = (taken, balance, t = translator()) => ({
  title: t("Kıb-Tek took money off your balance"),
  body: t("Tap to see how much, and what's left."),
  detail: t("{amount} taken off. {left} left.", { amount: t.tl(taken), left: t.tl(balance) }),
  tag: "deduction",
});

// For someone with several meters: says which one it's about. The push tag gets the meter's id, so one
// meter's notification doesn't replace another's, and `meter` is what a tap on it opens.
export function forMeter(r, meter, t = translator()) {
  const name = meter.name || t("Meter ending {digits}", { digits: meter.account.slice(-4) });
  return {
    ...r, text: `${name}\n${r.text}`, subject: `${name}: ${r.subject}`,
    ...(r.push ? { push: { ...r.push, title: `${name}: ${r.push.title}`, tag: `${r.push.tag}:${meter.id}`, meter: meter.id } } : {}),
  };
}

// The average day over the last week, the same figure the app shows as "Usual day" (`period` in
// dashboard/lib/derive.js). Kıb-Tek posts a day's use early the next morning, so a change belongs to
// the day before. Days that also had a credit or a charge are left out, and so is the first day.
// Null until two days are known, which is too little to go on.
export function usualDay(readings, tz, chargeAt = []) {
  if (readings.length < 2) return null;
  const day = dayFormat(tz), key = (t) => day.format(t);
  const latest = readings[readings.length - 1], first = key(readings[0].t), today = key(latest.t);
  const used = new Map(), mixed = new Set();
  let updated = false; // has today's update landed?
  for (let i = 1; i < readings.length; i++) {
    const { t, b } = readings[i], d = round2(readings[i - 1].b - b);
    if (!d || -d >= TOPUP_MIN) continue;
    const at = key(t), billed = addDays(at, -1);
    if (d > 0 && (b < 0 || chargeAt.includes(t))) { mixed.add(at); continue; }
    if (at === today) updated = true;
    if (d < 0) mixed.add(billed);
    else used.set(billed, (used.get(billed) || 0) + d);
  }
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(latest.t));
  let sum = 0, n = 0;
  for (let back = updated || hour >= 3 ? 1 : 2; back <= 6; back++) {
    const k = addDays(today, -back);
    if (k <= first || mixed.has(k)) continue;
    sum += used.get(k) || 0; n++;
  }
  return n >= 2 && sum > 0 ? round2(sum / n) : null;
}

const TOPUP_MIN = 50; // a smaller rise is a Kıb-Tek credit, not a payment
const dayFormat = (tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
const addDays = (key, n) => new Date(Date.parse(key) + n * 24 * 3600e3).toISOString().slice(0, 10);

// Which days-left warning is in force: 3 (about three days), 1 (the last one) or 0 (none). It has to
// climb a full day past a level before that level can be warned about again, so an average that
// wobbles around it doesn't repeat the message. `days` is null when there's nothing to go on.
export function warningLevel(days, before = 0) {
  if (days === null) return before;
  if (days <= 1 || (before === 1 && days <= 2)) return 1;
  if (days <= 3 || (before && days <= 4)) return 3;
  return 0;
}

// The words for it. A day's use comes off the next morning, so with 2.5 days left the third
// morning takes the balance below zero, and the day before that is the last one to top up.
export function daysLeftText(balance, days, now, tz, t = translator()) {
  if (balance <= 0) return { title: t("Your electricity balance has run out"), act: t("Top up now. The power can be cut.") };
  const n = Math.max(1, Math.ceil(days)), about = Math.round(days);
  if (n === 1) return { title: t("Less than a day of electricity left"), act: t("Top up today.") };
  const day = new Intl.DateTimeFormat(t.locale, { timeZone: tz, weekday: "long" }).format(now + (n - 1) * 24 * 3600e3);
  return {
    title: about === 1 ? t("About a day of electricity left") : t("About {n} days of electricity left", { n: about }),
    act: n === 2 ? t("Top up tomorrow.") : t("Top up by {day}.", { day }),
  };
}

// `warn`: from daysLeftText, when this report is a days-left warning.
export function buildReport(reading, a, env, now = new Date(), t = translator(), warn = null) {
  const tz = env.TIMEZONE || "Europe/Istanbul";
  const when = new Intl.DateTimeFormat(t.locale, {
    timeZone: tz, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  }).format(now);
  const { tl } = t;
  const threshold = env.LOW_BALANCE_TL ? parseFloat(env.LOW_BALANCE_TL) : reading.warningLimit;
  const low = reading.balance <= threshold;
  const usedIn = (u) => t("Used in the last {time}: {amount}", { time: fmtHours(u.hours, t), amount: tl(u.used) });

  const lines = [];
  if (warn) lines.push(`⚠️ ${warn.title}. ${warn.act}`, "");
  lines.push(`${low || warn ? "⚠️" : "⚡"} ${t("Electricity report, {when}", { when })}`);
  lines.push(reading.active ? t("Account {account} (active)", { account: reading.accountNumber }) : t("Account {account} (NOT ACTIVE)", { account: reading.accountNumber }));
  lines.push("");
  lines.push(t("Balance: {amount}", { amount: tl(reading.balance) }));
  if (a.topUp) lines.push(t("Top-up detected: +{amount}", { amount: tl(a.topUp) }));
  if (a.lastHourUsed !== null) lines.push(t("Used in the last hour: {amount}", { amount: tl(a.lastHourUsed) }));
  if (a.used6h && a.used6h.hours >= 2) lines.push(usedIn(a.used6h));
  if (a.used24h.hours >= 1) lines.push(usedIn(a.used24h));
  if (a.used7d.hours >= 30) lines.push(usedIn(a.used7d));
  if (a.hoursLeft !== null) lines.push(t("At this rate it lasts about {time}", { time: fmtHours(a.hoursLeft, t) }));
  if (a.lastHourUsed === null && !a.topUp) lines.push(t("First reading saved; usage shows from the next report."));
  lines.push("");
  lines.push(low
    ? t("Balance is at or below your warning limit of {amount}. Time to top up.", { amount: tl(threshold) })
    : t("Warning limit: {amount}", { amount: tl(threshold) }));

  // For a lock screen: `body` has no amounts, `detail` is for people who chose to see them.
  const push = warn ? {
    title: warn.title,
    body: `${warn.act} ${t("Tap to see your balance.")}`,
    detail: `${t("{amount} left.", { amount: tl(reading.balance) })} ${warn.act}`,
    tag: "low",
  } : {
    title: t("Your electricity balance is low"),
    body: t("Time to top up. Tap to see your balance."),
    detail: t("{amount} left. Your warning level is {limit}.", { amount: tl(reading.balance), limit: tl(threshold) }),
    tag: "low",
  };

  const amount = tl(reading.balance);
  const subject = warn ? `⚠️ ${warn.title}` : low ? `⚠️ ${t("Low balance: {amount} on electricity", { amount })}` : `⚡ ${t("{amount} on electricity", { amount })}`;
  return { text: lines.join("\n"), low: low || Boolean(warn), push, subject };
}

function fmtHours(hours, t) {
  if (hours < 48) return t("{h} h", { h: Math.round(hours) });
  const d = Math.floor(hours / 24);
  const h = Math.round(hours - d * 24);
  return h ? t("{d} days {h} h", { d, h }) : t("{d} days", { d });
}
