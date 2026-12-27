// Turns the Worker's hourly balance readings into the numbers the screens show. All money is TL.
// - A drop is usage, unless the balance ends below zero: that's Kıb-Tek's charge for running
//   into negative (cut-off/reconnection), shown separately and never counted as usage.
// - A rise of TOPUP_MIN or more is a top-up (payment); a smaller rise is an unexplained credit.
//   A top-up made while the balance was negative first clears that debt: `paid` is what was paid,
//   `cleared` the part that went to the negative balance, `amount` what was left to use.
// User corrections (lib/events.js) are passed in by the page; tests pass their own.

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
      time: b.time, t: Date.parse(b.time), balance: b.balance,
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
  const tz = data.timezone || "Europe/Istanbul";
  const readings = (data.readings || []).filter((r) => typeof r.balance === "number");
  const st = steps(readings, chargeAt);
  const latest = readings[readings.length - 1] || null;
  const limit = data.lowBalanceTl ?? null;

  const lastHour = st.length ? st[st.length - 1].used : null;
  const today = dayKey(now, tz);
  const spentToday = sum(st.filter((s) => dayKey(s.t, tz) === today), (s) => s.used);

  const last24 = st.filter((s) => s.t > now - 24 * H);
  const used24 = sum(last24, (s) => s.used);
  const hours24 = last24.length;
  const perHour = hours24 ? used24 / hours24 : 0;
  const hoursLeft = latest && perHour > 0 ? latest.balance / perHour : null;

  // Bar fill: balance against the highest balance seen (usually right after a top-up).
  const maxSeen = Math.max(...readings.map((r) => r.balance), limit || 0, 1);

  return {
    tz, latest, limit, lastHour, spentToday, hoursLeft, perHour: r2(perHour),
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

// History tab: Day = 24 hourly bars, Week = 7 daily bars, Month = 30 daily bars.
export function period(d, range, now = Date.now()) {
  if (range === "day") {
    const bars = hourlyBars(d.steps, now, 24).map((b) => ({ ...b, label: hourLabel(b.t, d.tz) }));
    return summarise(d, bars, 24 * H, now, "Last 24 hours");
  }
  const days = range === "week" ? 7 : 30;
  const bars = [];
  for (let i = days - 1; i >= 0; i--) {
    const t = now - i * 24 * H;
    const key = dayKey(t, d.tz);
    const inDay = d.steps.filter((s) => dayKey(s.t, d.tz) === key);
    // Kıb-Tek posts one update a day. A day's usage is unknown when that update was a net
    // credit or a charge (they hide the real usage), or the day is the first monitored one.
    const unknown = inDay.length > 0 && (inDay.some((s) => s.credit > 0 || s.charge > 0) || (d.firstT !== null && dayKey(d.firstT, d.tz) === key));
    bars.push({ t, key, unknown, value: inDay.length && !unknown ? sum(inDay, (s) => s.used) : null, label: dayLabel(t, d.tz, range) });
  }
  return summarise(d, bars, days * 24 * H, now, `Last ${days} days`);
}

function summarise(d, bars, span, now, title) {
  const withData = bars.filter((b) => b.value !== null);
  const total = sum(withData, (b) => b.value);
  const inSpan = d.steps.filter((s) => s.t > now - span);
  // Balance that went out without being recorded as usage: charges that ate positive balance,
  // plus any part of a pre-monitoring payment already gone by the first reading. How much of it
  // was real usage is unknown, so it stays out of the average and the days-left estimate.
  const gap = sum(d.topUps.filter((u) => u.offBook && u.t > now - span && d.firstT !== null && d.firstT >= u.t),
    (u) => Math.max(0, u.amount - d.firstBalance));
  const gone = r2(sum(inSpan, (s) => s.chargeFromBalance) + gap);
  return {
    title, bars, total, gone, out: r2(total + gone),
    avg: withData.length ? r2(total / withData.length) : 0,
    // "Topped up" = what was left to use after any negative balance was cleared. The cleared part
    // isn't counted again: it pays off the charges, which are totalled from the drops below zero.
    topUpTotal: sum(d.topUps.filter((u) => u.t > now - span), (u) => u.amount),
    paidTotal: sum(d.topUps.filter((u) => u.t > now - span), (u) => u.paid),
    unknownDays: bars.filter((b) => b.unknown).length,
    chargeTotal: sum(inSpan, (s) => s.charge),
    creditTotal: sum(inSpan, (s) => s.credit),
    peak: withData.reduce((m, b) => (b.value > (m?.value ?? -1) ? b : m), null),
  };
}

const hourLabel = (t, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit" }).format(new Date(t));
const dayLabel = (t, tz, range) =>
  new Intl.DateTimeFormat("en-GB", range === "week" ? { timeZone: tz, weekday: "short" } : { timeZone: tz, day: "numeric" }).format(new Date(t));

export function fmtLeft(h) {
  if (h === null) return "–";
  if (h < 48) return `~${Math.round(h)}h`;
  return `~${Math.round(h / 24)}d`;
}

export function fmtWhen(iso, tz, now = Date.now()) {
  if (!iso) return "Never";
  const t = Date.parse(iso);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(t);
  if (dayKey(t, tz) === dayKey(now, tz)) return `Today, ${time}`;
  if (dayKey(t, tz) === dayKey(now - 24 * H, tz)) return `Yesterday, ${time}`;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(t)}, ${time}`;
}

export function ago(iso, now = Date.now()) {
  if (!iso) return "No readings yet";
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (m < 2) return "Updated just now";
  if (m < 60) return `Updated ${m} min ago`;
  const h = Math.round(m / 60);
  return `Updated ${h} h ago`;
}
