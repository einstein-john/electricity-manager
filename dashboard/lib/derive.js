// Turns the Worker's hourly balance readings into the numbers the screens show. All money is TL.
// - A drop is usage, unless the balance ends below zero: that's Kıb-Tek's charge for running
//   into negative (cut-off/reconnection), shown separately and never counted as usage.
// - A rise of TOPUP_MIN or more is a top-up (payment); a smaller rise is an unexplained credit.
//   A top-up made while the balance was negative first clears that debt: `paid` is what was paid,
//   `cleared` the part that went to the negative balance, `amount` what was left to use.
// User corrections (payments not seen as a rise, drops that were charges) come from the
// Worker's KV via /history, never from the code; the page passes them in.

import { locale, t } from "./i18n.js";

const H = 3600e3;
const r2 = (n) => Math.round(n * 100) / 100;
export const TOPUP_MIN = 50;

export function steps(readings, chargeAt = []) {
  const out = [];
  for (let i = 1; i < readings.length; i++) {
    const a = readings[i - 1], b = readings[i];
    const d = r2(a.balance - b.balance);
    const drop = d > 0 ? d : 0, rise = d < 0 ? -d : 0;
    const charge = drop && (b.balance < 0 || chargeAt.includes(b.time)) ? drop : 0;
    out.push({
      time: b.time, t: Date.parse(b.time), balance: b.balance, prevBalance: a.balance, prevT: Date.parse(a.time),
      used: drop - charge, charge,
      topUp: rise >= TOPUP_MIN ? rise : 0, credit: rise && rise < TOPUP_MIN ? rise : 0,
      cleared: rise >= TOPUP_MIN && a.balance < 0 ? -a.balance : 0,
      // The part of a charge that ate positive balance (the rest went into debt, which a later
      // top-up clears and which is already taken off that top-up's "to use" amount).
      chargeFromBalance: charge ? r2(Math.min(charge, Math.max(a.balance, 0))) : 0,
    });
  }
  return out;
}

export function dayKey(t, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

const sum = (xs, f) => r2(xs.reduce((s, x) => s + f(x), 0));

export function derive(data, now = Date.now(), { payments = [], chargeAt = [] } = {}) {
  const tz = data.timezone || "Europe/Athens";
  const readings = (data.readings || []).filter((r) => typeof r.balance === "number");
  const st = steps(readings, chargeAt);
  const latest = readings[readings.length - 1] || null;
  const limit = data.lowBalanceTl ?? null;

  const lastHour = st.length ? st[st.length - 1].used : null;
  const today = dayKey(now, tz);
  const spentToday = sum(st.filter((s) => dayKey(s.t, tz) === today), (s) => s.used);
  // Yesterday's usage, from this morning's update (null until it has been read).
  const yKey = prevKey(today);
  const yBilled = st.filter((s) => billedDay(s, tz) === yKey);
  const yesterday = !yBilled.length ? null : yBilled.some((s) => s.credit > 0 || s.charge > 0) ? "unknown" : sum(yBilled, (s) => s.used);

  const last24 = st.filter((s) => s.t > now - 24 * H);
  const used24 = sum(last24, (s) => s.used);
  const hours24 = last24.length;
  const perHour = hours24 ? used24 / hours24 : 0;
  const hoursLeft = latest && perHour > 0 ? latest.balance / perHour : null;

  // Bar fill: balance against the highest balance seen (usually right after a top-up).
  const maxSeen = Math.max(...readings.map((r) => r.balance), limit || 0, 1);

  return {
    tz, latest, limit, lastHour, spentToday, yesterday, hoursLeft, perHour: r2(perHour),
    fill: latest ? Math.min(1, latest.balance / maxSeen) : 0,
    limitMark: limit ? Math.min(1, limit / maxSeen) : null,
    hourly24: hourlyBars(st, now, 24),
    topUps: [
      ...st.filter((s) => s.topUp > 0).map((s) => ({ time: s.time, t: s.t, paid: s.topUp, cleared: r2(s.cleared), amount: r2(s.topUp - s.cleared), balance: s.balance })),
      ...payments.map((p) => ({ time: p.time, t: Date.parse(p.time), paid: p.paid, cleared: p.cleared || 0, amount: r2(p.paid - (p.cleared || 0)), balance: null, offBook: true, note: p.note })),
    ].sort((a, b) => b.t - a.t),
    sinceTopUp: ledger(st, latest),
    firstT: readings.length ? Date.parse(readings[0].time) : null,
    firstBalance: readings.length ? readings[0].balance : null,
    adjustments: st.filter((s) => s.charge > 0 || s.credit > 0)
      .map((s) => ({ time: s.time, amount: s.charge ? -s.charge : s.credit, kind: s.charge ? "charge" : "credit", balance: s.balance })).reverse(),
    steps: st,
  };
}

// "Since last top-up": what the last top-up left to use, plus credits, minus usage and charges,
// which should add up to the current balance.
export function ledger(st, latest) {
  let i = st.length - 1;
  while (i >= 0 && !(st[i].topUp > 0)) i--;
  if (i < 0 || !latest) return null;
  const top = st[i], after = st.slice(i + 1);
  const start = r2(top.balance);
  const credits = sum(after, (s) => s.credit);
  const used = sum(after, (s) => s.used), charges = sum(after, (s) => s.charge);
  const available = r2(start + credits);
  return { time: top.time, paid: top.topUp, cleared: r2(top.cleared), start, credits, available, used, charges,
    balance: latest.balance, matches: Math.abs(available - used - charges - latest.balance) < 0.02 };
}

// One bar per clock hour for the last n hours (null where we have no reading).
export function hourlyBars(st, now, n) {
  const end = Math.floor(now / H) * H;
  const bars = [];
  for (let i = n - 1; i >= 0; i--) {
    const from = end - i * H, to = from + H;
    const inHour = st.filter((s) => s.t > from && s.t <= to);
    bars.push({ t: from, value: inHour.length ? sum(inHour, (s) => s.used) : null });
  }
  return bars;
}

// Kıb-Tek posts one update a day, early the next morning (about 02:00 local). So a daily
// update's usage (or credit) belongs to the day before the one it lands on. Charges and
// top-ups keep the date they really happened.
export function prevKey(key) {
  const [y, m, dd] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd - 1)).toISOString().slice(0, 10);
}
export function billedDay(s, tz) {
  return s.charge > 0 || s.topUp > 0 ? dayKey(s.t, tz) : prevKey(dayKey(s.t, tz));
}
const nextDay = (key) => new Date(Date.parse(key) + 24 * H).toISOString().slice(0, 10);

// One entry per calendar month that has at least one known day, oldest first, for up to a year:
// the average day (months aren't all complete, so totals can't be compared) and what it's based on.
// `data.older` holds the balance changes from before `data.readings`, as [time, balance].
export function months(data, now = Date.now(), { chargeAt = [] } = {}) {
  const tz = data.timezone || "Europe/Athens";
  const all = [...(data.older || []).map(([t, balance]) => ({ time: new Date(t).toISOString(), balance })), ...(data.readings || [])]
    .filter((r) => typeof r.balance === "number");
  if (all.length < 2) return [];
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }); // made once: this covers years
  const used = new Map(), mixed = new Set();
  let end = prevKey(day.format(Date.parse(all[all.length - 1].time))); // the last day whose update has been read
  let updated = false;
  for (const s of steps(all, chargeAt)) {
    if (!s.used && !s.charge && !s.credit) continue;
    const at = day.format(s.t), billed = prevKey(at);
    if (s.charge) { mixed.add(at); continue; }
    if (s.credit) mixed.add(billed); else used.set(billed, (used.get(billed) || 0) + s.used);
    updated = billed === end;
  }
  if (!updated && Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(all[all.length - 1].time))) < 3) end = prevKey(end);
  const out = new Map();
  for (let k = nextDay(day.format(Date.parse(all[0].time))); k <= end; k = nextDay(k)) {
    if (mixed.has(k)) continue;
    const key = k.slice(0, 7), m = out.get(key) || { key, total: 0, days: 0 };
    m.total = r2(m.total + (used.get(k) || 0)); m.days++;
    out.set(key, m);
  }
  const from = day.format(now - 334 * 24 * H).slice(0, 7); // eleven months back
  return [...out.values()].filter((m) => m.key >= from).map((m) => ({ ...m, avg: r2(m.total / m.days), t: Date.parse(`${m.key}-15T12:00:00Z`) }));
}
// How many daily updates a step covers: more than one when readings were missing across a morning.
function daysCovered(s, tz) {
  let n = 0, k = dayKey(s.t, tz);
  const from = dayKey(s.prevT, tz);
  while (k > from) { n++; k = prevKey(k); }
  return Math.max(1, n);
}

// History tab: Day = 24 hourly bars, Week = 7 daily bars, Month = 30 daily bars.
export function period(d, range, now = Date.now()) {
  if (range === "day") {
    const bars = hourlyBars(d.steps, now, 24).map((b) => ({ ...b, label: hourLabel(b.t, d.tz) }));
    const inSpan = d.steps.filter((s) => s.t > now - 24 * H);
    return summarise(d, bars, inSpan, now, "Last 24 hours");
  }
  const days = range === "week" ? 7 : 30;
  const latestKey = d.latest ? dayKey(Date.parse(d.latest.time), d.tz) : null;
  const latestLocalHour = d.latest ? Number(new Intl.DateTimeFormat("en-GB", { timeZone: d.tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(d.latest.time))) : 0;
  const firstKey = d.firstT !== null ? dayKey(d.firstT, d.tz) : null;
  const bars = [], keys = new Set();
  for (let i = days - 1; i >= 0; i--) {
    const t = now - i * 24 * H;
    const key = dayKey(t, d.tz);
    keys.add(key);
    const billed = d.steps.filter((s) => billedDay(s, d.tz) === key);
    // Not known until the next morning's update has been read.
    const nextKey = nextDay(key);
    const pending = latestKey === null || latestKey < nextKey || (latestKey === nextKey && latestLocalHour < 3 && !billed.some((s) => s.used > 0 || s.credit > 0));
    const covers = Math.max(1, ...billed.filter((s) => s.used > 0 || s.credit > 0).map((s) => daysCovered(s, d.tz)));
    // Unknown when the update was a net credit, a charge happened that day, or the day began
    // before monitoring did.
    const before = firstKey === null || key < firstKey;
    const unknown = !pending && !before && (billed.some((s) => s.credit > 0 || s.charge > 0) || key === firstKey);
    const value = pending || unknown || before ? null : sum(billed, (s) => s.used);
    bars.push({ t, key, pending: pending && !before, unknown, covers, value, label: dayLabel(t, d.tz, range) });
  }
  const inSpan = d.steps.filter((s) => keys.has(billedDay(s, d.tz)));
  return summarise(d, bars, inSpan, now, `Last ${days} days`, days * 24 * H);
}

function summarise(d, bars, inSpan, now, title, span = 24 * H) {
  const withData = bars.filter((b) => b.value !== null);
  const total = sum(withData, (b) => b.value);
  // Balance that went out without being recorded as usage: charges that ate positive balance,
  // plus any part of a pre-monitoring payment already gone by the first reading. How much of it
  // was real usage is unknown, so it stays out of the average and the days-left estimate.
  const offBook = d.topUps.filter((u) => u.offBook && u.t > now - span && d.firstT !== null && d.firstT >= u.t);
  const gap = sum(offBook, (u) => Math.max(0, u.amount - d.firstBalance));
  const gone = r2(sum(inSpan, (s) => s.chargeFromBalance) + gap);
  const topUpTotal = r2(sum(inSpan, (s) => s.topUp - s.cleared) + sum(offBook, (u) => u.amount));
  const paidTotal = r2(sum(inSpan, (s) => s.topUp) + sum(offBook, (u) => u.paid));
  const creditTotal = sum(inSpan, (s) => s.credit);
  const usedInSpan = sum(inSpan, (s) => s.used);
  // Money in and out: balance at the start + in − out = balance now. A payment made before
  // monitoring started already counts the whole "to use" amount, so the start is 0 then.
  const startBalance = offBook.length ? 0 : inSpan.length ? inSpan[0].prevBalance : (d.latest?.balance ?? 0);
  const endBalance = d.latest?.balance ?? 0;
  const pendingUsed = r2(usedInSpan - total); // deducted in the period but billed to a day not shown as known
  const other = r2(startBalance + topUpTotal + creditTotal - usedInSpan - gone - endBalance);
  return {
    title, bars, total, gone, out: r2(total + gone),
    avg: withData.length ? r2(total / withData.length) : 0,
    topUpTotal, paidTotal, creditTotal, startBalance, endBalance, usedInSpan, pendingUsed, other,
    chargeTotal: sum(inSpan, (s) => s.charge),
    unknownDays: bars.filter((b) => b.unknown).length,
    pendingDays: bars.filter((b) => b.pending).length,
    multiDay: bars.filter((b) => b.covers > 1),
    peak: withData.reduce((m, b) => (b.value > (m?.value ?? -1) ? b : m), null),
  };
}

const hourLabel = (at, tz) => new Intl.DateTimeFormat(locale(), { timeZone: tz, hour: "2-digit" }).format(new Date(at));
const dayLabel = (at, tz, range) =>
  new Intl.DateTimeFormat(locale(), range === "week" ? { timeZone: tz, weekday: "short" } : { timeZone: tz, day: "numeric" }).format(new Date(at));

export function fmtLeft(h) {
  if (h === null) return "–";
  if (h < 48) return `~${Math.round(h)}h`;
  return `~${Math.round(h / 24)}d`;
}

export function fmtWhen(iso, tz, now = Date.now()) {
  if (!iso) return t("Never");
  const at = Date.parse(iso);
  const time = new Intl.DateTimeFormat(locale(), { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(at);
  if (dayKey(at, tz) === dayKey(now, tz)) return t("Today, {time}", { time });
  if (dayKey(at, tz) === dayKey(now - 24 * H, tz)) return t("Yesterday, {time}", { time });
  return `${new Intl.DateTimeFormat(locale(), { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(at)}, ${time}`;
}

export function ago(iso, now = Date.now()) {
  if (!iso) return t("No readings yet");
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (m < 2) return t("Updated just now");
  if (m < 60) return t("Updated {n} min ago", { n: m });
  const h = Math.round(m / 60);
  return t("Updated {n} h ago", { n: h });
}
