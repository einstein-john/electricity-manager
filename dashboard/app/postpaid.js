"use client";

// Screens for postpaid (billed) accounts. The Worker works out bills and payments; this only shows them.
import { fmtWhen, ago } from "../lib/derive.js";
import { PayLink, Row, tl } from "./parts.js";

const day = (iso, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short" }).format(new Date(iso));

export function PostpaidNow({ data, tz, theme, refresh }) {
  const { due, active, overdue, cutoffTl, billDays, open = [] } = data;
  const st = data.status || {};
  const unreachable = st.lastOk === false;
  const [int, dec] = due === null ? [] : tl(due).split(".");

  return (
    <>
      <div className="top">
        <div className="status">
          <span className={`dot ${unreachable || active === false ? "off" : ""}`} />
          {unreachable ? "Kıb-Tek unreachable" : active === null ? "No reading yet" : active ? "Meter active" : "Meter not active"}
        </div>
        <div className="icons">{refresh}{theme}</div>
      </div>

      <section className="balance hx-hero">
        <div className="label">To pay</div>
        {due === null
          ? <><div className="big">–</div><p className="hx-left">Kıb-Tek isn't showing an amount for this account. {data.lastDue !== null ? `The last one was ${tl(data.lastDue)} TL.` : "We'll tell you if the meter stops being active, and about bills if an amount appears."}</p></>
          : <>
              <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
              <p className="hx-lead">{due === 0 ? "Nothing to pay" : data.nextDueBy ? `Next due date: about ${day(data.nextDueBy, tz)}` : overdue >= due ? "All overdue" : overdue > 0 ? "Part overdue, the rest has no known due date" : "Due date not known"}</p>
              <div className="track" role="meter" aria-label="Overdue bills against the cut-off limit" aria-valuemin={0} aria-valuemax={cutoffTl} aria-valuenow={Math.min(overdue, cutoffTl)} aria-valuetext={`${tl(overdue)} TL overdue, cut-off at ${cutoffTl} TL`}><div className={`fill ${overdue > 0 ? "low" : ""}`} style={{ width: `${Math.min(1, overdue / cutoffTl) * 100}%` }} /></div>
              <div className="track-meta"><span className={overdue > 0 ? "warn" : ""}>{tl(overdue)} overdue</span><span>Cut-off {cutoffTl}</span></div>
            </>}
        {due !== 0 && <PayLink account={data.account} type="postpaid" />}
      </section>

      {open.length > 0 && <>
        <h2>Unpaid bills</h2>
        <div className="list">
          {open.map((b) => (
            <div className="item" key={b.seen}>
              <div className="grow">
                <div className="t">{b.dueBy ? `Due about ${day(b.dueBy, tz)}` : "Due date not known"}</div>
                <div className="sub">{b.dueBy ? `First seen ${day(b.seen, tz)}` : "From before monitoring started"}{b.left < b.amount ? ` · part of ${tl(b.amount)} paid` : ""}</div>
              </div>
              <div className="right strong">{tl(b.left)} TL</div>
            </div>
          ))}
        </div>
        <p className="hx-left">Due dates are estimates: {billDays} days after the amount went up. Check your bill for the exact date.</p>
      </>}

      {st.lastError && (
        <div className="now-problem" role="status">
          <b>The last check had a problem</b>
          <small>{st.lastError}</small>
        </div>
      )}
      <div className="updated">{ago(st.lastRunAt)}</div>
    </>
  );
}

const KIND = {
  bill: { title: "New bill", sign: "+" },
  payment: { title: "You paid", sign: "−" },
  cut: { title: "Meter stopped being active" },
  restored: { title: "Meter active again" },
};

export function PostpaidHistory({ data, tz, theme }) {
  const events = data.events || [];
  return (
    <>
      <div className="top"><h1>History</h1>{theme}</div>
      <h2>Bills and payments</h2>
      {events.length === 0 && <p className="hx-left">Nothing yet. New bills and payments show here when the amount to pay changes.</p>}
      {events.map((e) => {
        const k = KIND[e.kind] || { title: "Account update", sign: "" };
        return <Row key={e.kind + e.time} label={k.title} sub={fmtWhen(e.time, tz)} value={e.amount === null ? null : `${k.sign}${tl(e.amount)} TL`} />;
      })}
    </>
  );
}
