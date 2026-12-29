import { round2 } from "./kibtek.js";

export const KEEP_HOURS = 24 * 35; // ~a month of hourly readings plus margin (for the dashboard)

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

export const deductionPush = (taken, balance) => ({
  title: "Kıb-Tek took money off your balance",
  body: "Tap to see how much, and what's left.",
  detail: `${taken.toFixed(2)} TL taken off. ${balance.toFixed(2)} TL left.`,
  tag: "deduction",
});

// For someone with several meters: says which one it's about. The push tag gets the meter's id, so one
// meter's notification doesn't replace another's, and `meter` is what a tap on it opens.
export function forMeter(r, meter) {
  const name = meterName(meter);
  return {
    ...r, text: `${name}\n${r.text}`, subject: `${name}: ${r.subject}`,
    ...(r.push ? { push: { ...r.push, title: `${name}: ${r.push.title}`, tag: `${r.push.tag}:${meter.id}`, meter: meter.id } } : {}),
  };
}
const meterName = (m) => m.name || `Meter ending ${m.account.slice(-4)}`;

export function buildReport(reading, a, env, now = new Date()) {
  const tz = env.TIMEZONE || "Europe/Istanbul";
  const when = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
  }).format(now);
  const tl = (n) => `${n.toFixed(2)} TL`;
  const threshold = env.LOW_BALANCE_TL ? parseFloat(env.LOW_BALANCE_TL) : reading.warningLimit;
  const low = reading.balance <= threshold;

  const lines = [];
  lines.push(`${low ? "⚠️" : "⚡"} Electricity report, ${when}`);
  lines.push(`Account ${reading.accountNumber} (${reading.active ? "active" : "NOT ACTIVE"})`);
  lines.push("");
  lines.push(`Balance: ${tl(reading.balance)}`);
  if (a.topUp) lines.push(`Top-up detected: +${tl(a.topUp)}`);
  if (a.lastHourUsed !== null) lines.push(`Used in the last hour: ${tl(a.lastHourUsed)}`);
  if (a.used6h && a.used6h.hours >= 2) lines.push(`Used in the last ${fmtHours(a.used6h.hours)}: ${tl(a.used6h.used)}`);
  if (a.used24h.hours >= 1) lines.push(`Used in the last ${fmtHours(a.used24h.hours)}: ${tl(a.used24h.used)}`);
  if (a.used7d.hours >= 30) lines.push(`Used in the last ${fmtHours(a.used7d.hours)}: ${tl(a.used7d.used)}`);
  if (a.hoursLeft !== null) lines.push(`At this rate it lasts about ${fmtHours(a.hoursLeft)}`);
  if (a.lastHourUsed === null && !a.topUp) lines.push("First reading saved; usage shows from the next report.");
  lines.push("");
  lines.push(low
    ? `Balance is at or below your warning limit of ${tl(threshold)}. Time to top up.`
    : `Warning limit: ${tl(threshold)}`);

  // For a lock screen: `body` has no amounts, `detail` is for people who chose to see them.
  const push = {
    title: "Your electricity balance is low",
    body: "Time to top up. Tap to see your balance.",
    detail: `${tl(reading.balance)} left. Your warning level is ${tl(threshold)}.`,
    tag: "low",
  };

  return { text: lines.join("\n"), low, push, subject: `${low ? "⚠️ Low balance: " : "⚡ "}${tl(reading.balance)} on electricity` };
}

function fmtHours(h) {
  if (h < 48) return `${Math.round(h)} h`;
  const d = Math.floor(h / 24);
  const r = Math.round(h - d * 24);
  return r ? `${d} days ${r} h` : `${d} days`;
}
