// Postpaid (billed) accounts. Kıb-Tek's public page gives far less than for prepaid: the meter's
// status and, at most, an amount to pay. The bills themselves need a login with phone number, ID
// number and a verification code, so bills and payments are worked out from changes in the amount.

import { translator } from "./i18n.js";
import { round2 } from "./kibtek.js";

const DAY = 24 * 3600e3;
// Kıb-Tek's postpaid page: "Each bill has a 30 days of payment period. If expired invoices
// exceeds 675 TL, power will be cut off."
export const BILL_DAYS = 30;
export const CUTOFF_TL = 675;
export const REMIND_DAYS = 5;
export const KEEP_DAYS = 730;

// A rise in the amount is a new bill and a fall is a payment, which pays the oldest bill first.
// `history` is [{t, due, active}], oldest first; null means Kıb-Tek didn't say.
// An amount already there at the first reading has an unknown age, so it gets no due date.
export function analysePostpaid(history, now = Date.now()) {
  const events = [];
  let open = [];
  let prev = null, prevActive = null;
  for (const r of history) {
    if (r.active !== null) {
      if (prevActive !== null && r.active !== prevActive) events.push({ t: r.t, kind: r.active ? "restored" : "cut" });
      prevActive = r.active;
    }
    if (r.due === null) continue;
    const diff = round2(r.due - (prev ?? 0));
    if (prev === null) {
      if (r.due > 0) open.push({ t: r.t, amount: r.due, left: r.due, dueBy: null });
    } else if (diff > 0) {
      open.push({ t: r.t, amount: diff, left: diff, dueBy: r.t + BILL_DAYS * DAY });
      events.push({ t: r.t, kind: "bill", amount: diff });
    } else if (diff < 0) {
      let paid = -diff;
      for (const b of open) {
        const part = Math.min(b.left, paid);
        b.left = round2(b.left - part);
        paid = round2(paid - part);
      }
      open = open.filter((b) => b.left > 0);
      events.push({ t: r.t, kind: "payment", amount: -diff });
    }
    prev = r.due;
  }
  // Without an amount now, what's still open is unknown: don't show or chase old bills.
  const due = history.length ? history[history.length - 1].due : null;
  if (due === null) open = [];
  const dated = open.filter((b) => b.dueBy !== null);
  return {
    due,
    lastDue: prev,
    active: prevActive,
    open,
    overdue: round2(dated.filter((b) => b.dueBy <= now).reduce((s, b) => s + b.left, 0)),
    nextDueBy: dated.find((b) => b.dueBy > now)?.dueBy ?? null,
    events: events.reverse(),
  };
}

// Things worth a message now. Each has a key so it's only sent once.
export function postpaidAlerts(a, now = Date.now()) {
  const out = a.events.map((e) => ({ key: `${e.kind}:${e.t}`, t: e.t, kind: e.kind, amount: e.amount }));
  for (const b of a.open) {
    if (b.dueBy === null) continue;
    if (b.dueBy <= now) out.push({ key: `overdue:${b.t}`, t: b.dueBy, kind: "overdue", amount: b.left });
    else if (b.dueBy - now <= REMIND_DAYS * DAY) out.push({ key: `soon:${b.t}`, t: b.dueBy - REMIND_DAYS * DAY, kind: "soon", amount: b.left, dueBy: b.dueBy });
  }
  return out;
}

export function buildPostpaidReport(reading, a, alerts, env, now = new Date(), t = translator()) {
  const tz = env.TIMEZONE || "Europe/Istanbul";
  const fmt = (at, o) => new Intl.DateTimeFormat(t.locale, { timeZone: tz, ...o }).format(new Date(at));
  const day = (at) => fmt(at, { day: "numeric", month: "short" });
  const { tl } = t;
  const low = reading.active === false || a.overdue > 0 || alerts.some((x) => ["bill", "soon", "cut"].includes(x.kind));

  const text = {
    bill: (x) => t("New bill: {amount}", { amount: tl(x.amount) }),
    payment: (x) => t("Payment received: {amount}", { amount: tl(x.amount) }),
    soon: (x) => t("{amount} is due by about {day}", { amount: tl(x.amount), day: day(x.dueBy) }),
    overdue: (x) => t("{amount} has passed its {days}-day payment period", { amount: tl(x.amount), days: BILL_DAYS }),
    cut: () => t("The meter is no longer active"),
    restored: () => t("The meter is active again"),
  };

  const when = fmt(now, { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const lines = [`${low ? "⚠️" : "⚡"} ${t("Electricity bill, {when}", { when })}`];
  const account = { account: reading.accountNumber };
  lines.push(reading.active === null ? t("Account {account}, postpaid", account) : reading.active ? t("Account {account}, postpaid (active)", account) : t("Account {account}, postpaid (NOT ACTIVE)", account), "");
  if (alerts.length) lines.push(...alerts.map((x) => text[x.kind](x)), "");
  lines.push(reading.due === null ? t("Amount to pay: not shown by Kıb-Tek") : t("Amount to pay: {amount}", { amount: tl(reading.due) }));
  if (reading.due !== null && a.nextDueBy) lines.push(t("Next due date: about {day}", { day: day(a.nextDueBy) }));
  if (a.overdue > 0) lines.push(t("Overdue: {amount}. Kıb-Tek cuts the power when overdue bills pass {limit}.", { amount: tl(a.overdue), limit: tl(CUTOFF_TL) }));

  // For a lock screen: `body` has no amounts, `detail` is for people who chose to see them.
  const plain = { bill: t("New bill"), payment: t("Payment received"), soon: t("A bill is due soon"), overdue: t("A bill is overdue"), cut: t("The meter is no longer active"), restored: t("The meter is active again") };
  const push = {
    title: alerts.length === 1 ? plain[alerts[0].kind] : t("Electricity update"),
    body: alerts.length === 1 ? t("Tap to see the details.") : `${[...new Set(alerts.map((x) => plain[x.kind]))].join(". ")}.`,
    detail: `${alerts.map((x) => text[x.kind](x)).join(". ")}.`,
    tag: "bill",
  };

  return { text: lines.join("\n"), low, push, subject: `${low ? "⚠️ " : "⚡ "}${reading.due === null ? t("Electricity bill") : t("Electricity bill: {amount} to pay", { amount: tl(reading.due) })}` };
}
