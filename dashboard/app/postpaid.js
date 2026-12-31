"use client";

// Screens for postpaid (billed) accounts. The Worker works out bills and payments; this only shows them.
import { fmtWhen, ago } from "../lib/derive.js";
import { locale, num, t } from "../lib/i18n.js";
import { useCount } from "./motion.js";
import { PayLink, Row, split, tl } from "./parts.js";

const day = (iso, tz) => new Intl.DateTimeFormat(locale(), { timeZone: tz, day: "numeric", month: "short" }).format(new Date(iso));

export function PostpaidNow({ data, tz, theme, refresh }) {
  const { due, active, overdue, cutoffTl, billDays, open = [] } = data;
  const st = data.status || {};
  const unreachable = st.lastOk === false;
  const shown = useCount(due);
  const [int, dec] = shown === null ? [] : split(shown);

  return (
    <>
      <div className="top">
        <div className="status">
          <span className={`dot ${unreachable || active === false ? "off" : ""}`} />
          {unreachable ? t("Kıb-Tek unreachable") : active === null ? t("No reading yet") : active ? t("Meter active") : t("Meter not active")}
        </div>
        <div className="icons">{refresh}{theme}</div>
      </div>

      <section className="balance hx-hero">
        <div className="label">{t("To pay")}</div>
        {due === null
          ? <><div className="big">–</div><p className="hx-left">{t("Kıb-Tek isn't showing an amount for this account.")} {data.lastDue !== null ? t("The last one was {amount} TL.", { amount: tl(data.lastDue) }) : t("We'll tell you if the meter stops being active, and about bills if an amount appears.")}</p></>
          : <>
              <div className="big">{int}<small>{dec}</small><span className="unit">TL</span></div>
              <p className="hx-lead">{due === 0 ? t("Nothing to pay") : data.nextDueBy ? t("Next due date: about {day}", { day: day(data.nextDueBy, tz) }) : overdue >= due ? t("All overdue") : overdue > 0 ? t("Part overdue, the rest has no known due date") : t("Due date not known")}</p>
              <div className="track" role="meter" aria-label={t("Overdue bills against the cut-off limit")} aria-valuemin={0} aria-valuemax={cutoffTl} aria-valuenow={Math.min(overdue, cutoffTl)} aria-valuetext={t("{amount} TL overdue, cut-off at {limit} TL", { amount: tl(overdue), limit: num(cutoffTl) })}><div className={`fill ${overdue > 0 ? "low" : ""}`} style={{ width: `${Math.min(1, overdue / cutoffTl) * 100}%` }} /></div>
              <div className="track-meta"><span className={overdue > 0 ? "warn" : ""}>{t("{amount} overdue", { amount: tl(overdue) })}</span><span>{t("Cut-off {limit}", { limit: num(cutoffTl) })}</span></div>
            </>}
        {due !== 0 && <PayLink account={data.account} type="postpaid" />}
      </section>

      {open.length > 0 && <>
        <h2>{t("Unpaid bills")}</h2>
        <div className="list">
          {open.map((b) => (
            <div className="item" key={b.seen}>
              <div className="grow">
                <div className="t">{b.dueBy ? t("Due about {day}", { day: day(b.dueBy, tz) }) : t("Due date not known")}</div>
                <div className="sub">{b.dueBy ? t("First seen {day}", { day: day(b.seen, tz) }) : t("From before monitoring started")}{b.left < b.amount ? ` · ${t("part of {amount} paid", { amount: tl(b.amount) })}` : ""}</div>
              </div>
              <div className="right strong">{tl(b.left)} TL</div>
            </div>
          ))}
        </div>
        <p className="hx-left">{t("Due dates are estimates: {n} days after the amount went up. Check your bill for the exact date.", { n: billDays })}</p>
      </>}

      {st.lastError && (
        <div className="now-problem" role="status">
          <b>{t("The last check had a problem")}</b>
          <small>{t("Details: {error}", { error: st.lastError })}</small>
        </div>
      )}
      <div className="updated">{ago(st.lastRunAt)}</div>
    </>
  );
}

const kinds = () => ({
  bill: { title: t("New bill"), sign: "+" },
  payment: { title: t("You paid"), sign: "−" },
  cut: { title: t("Meter stopped being active") },
  restored: { title: t("Meter active again") },
});

export function PostpaidHistory({ data, tz, theme, people }) {
  const events = data.events || [];
  return (
    <>
      <div className="top"><h1>{t("History")}</h1>{theme}</div>
      {people}
      <h2>{t("Bills and payments")}</h2>
      {events.length === 0 && <p className="hx-left">{t("Nothing yet. New bills and payments show here when the amount to pay changes.")}</p>}
      {events.map((e) => {
        const k = kinds()[e.kind] || { title: t("Account update"), sign: "" };
        return <Row key={e.kind + e.time} label={k.title} sub={fmtWhen(e.time, tz)} value={e.amount === null ? null : `${k.sign}${tl(e.amount)} TL`} />;
      })}
    </>
  );
}
