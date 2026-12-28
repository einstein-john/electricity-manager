"use client";

// Screens for postpaid (billed) accounts. The Worker works out bills and payments; this only shows them.
import { fmtWhen, ago } from "../lib/derive.js";

const tl = (n) => n.toFixed(2);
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

      <section className="balance">
        <div className="label">To pay</div>
        {due === null
          ? <><div className="big">–</div><div className="hero-sub">Kıb-Tek isn't showing an amount for this account.{data.lastDue !== null ? ` The last one was ${tl(data.lastDue)} TL.` : ""}</div></>
          : <>
              <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
              <div className="hero-sub">{due === 0 ? "Nothing to pay" : data.nextDueBy ? `Next due date: about ${day(data.nextDueBy, tz)}` : overdue >= due ? "All overdue" : overdue > 0 ? "Part overdue, the rest has no known due date" : "Due date not known"}</div>
              <div className="track" role="meter" aria-label="Overdue bills against the cut-off limit" aria-valuemin={0} aria-valuemax={cutoffTl} aria-valuenow={Math.min(overdue, cutoffTl)} aria-valuetext={`${tl(overdue)} TL overdue, cut-off at ${cutoffTl} TL`}><div className={`fill ${overdue > 0 ? "low" : ""}`} style={{ width: `${Math.min(1, overdue / cutoffTl) * 100}%` }} /></div>
              <div className="track-meta"><span className={overdue > 0 ? "warn" : ""}>{tl(overdue)} overdue</span><span>Cut-off {cutoffTl}</span></div>
            </>}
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
        <div className="note">Due dates are estimates: {billDays} days after the amount went up. Check your bill for the exact date.</div>
      </>}

      {st.lastError && <><h2>Alerts</h2><div className="list"><div className="item"><div className="grow"><div className="t">Last run had an error</div><div className="sub">{st.lastError}</div></div></div></div></>}
      <div className="updated">{ago(st.lastRunAt)}</div>
    </>
  );
}

const KIND = {
  bill: { title: "New bill", sign: "+", cls: "neg" },
  payment: { title: "Payment", sign: "−", cls: "pos" },
  cut: { title: "Meter stopped being active" },
  restored: { title: "Meter active again" },
};

export function PostpaidHistory({ data, tz, theme }) {
  const events = data.events || [];
  return (
    <>
      <div className="top"><h1>History</h1>{theme}</div>
      <h2>Bills and payments</h2>
      <div className="list">
        {events.length === 0 && <div className="item"><div className="sub">Nothing yet. New bills and payments show here when the amount to pay changes.</div></div>}
        {events.map((e) => {
          const k = KIND[e.kind] || { title: "Account update" };
          return (
            <div className="item ev" key={e.kind + e.time}>
              <div className="grow">
                <div className="ev-top"><span className="t">{k.title}</span>{e.amount !== null && <span className={`amt ${k.cls || ""}`}>{k.sign || ""}{tl(e.amount)}</span>}</div>
                <div className="sub">{fmtWhen(e.time, tz)}</div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
