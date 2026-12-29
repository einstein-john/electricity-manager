"use client";

// History tab, written for someone who knows nothing about the account: one answer first
// ("you use about X a day"), then a chart, and everything detailed behind a tap.
import { useMemo, useState } from "react";
import { period, fmtWhen } from "../lib/derive.js";
import { Days, Months, More, Row, tl, r2, plural, lasts } from "./parts.js";


export default function History({ d, months, theme }) {
  const [range, setRange] = useState("week");
  const p = useMemo(() => period(d, range), [d, range]);
  const known = p.bars.filter((b) => b.value !== null);
  const knownDays = known.reduce((n, b) => n + b.covers, 0);
  // Months only once there are two to compare.
  const views = months.length > 1 ? ["week", "month", "year"] : ["week", "month"];
  const year = range === "year" && months.length > 1;
  const [int, dec] = tl(p.avg).split(".");
  const bal = d.latest?.balance ?? null;
  const since = Date.now() - (range === "week" ? 7 : 30) * 24 * 3600e3;
  const events = [
    ...d.topUps.map((t) => ({ ...t, kind: "topup" })),
    ...d.adjustments.map((a) => ({ ...a, t: Date.parse(a.time) })),
  ].filter((e) => e.t > since).sort((a, b) => b.t - a.t);

  return (
    <>
      <div className="top"><h1>History</h1>{theme}</div>
      <div className="seg">
        {views.map((r) => (
          <button key={r} className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setRange(r)}>{{ week: "Week", month: "Month", year: "Year" }[r]}</button>
        ))}
      </div>

      {year && <><h2>Each month</h2><Months list={months} /></>}
      {!year && <><section className="balance hx-hero">
        {known.length > 0 ? (
          <>
            <div className="label">You use about</div>
            <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
            <p className="hx-lead">of electricity a day</p>
          </>
        ) : <p className="hx-lead">No full day recorded yet. Your first daily figure shows up the morning after.</p>}
        {bal !== null && (
          <p className="hx-left">
            <b>{tl(bal)} TL</b> {bal < 0 ? "on the meter. That means money is owed." : p.avg > 0 ? <>left on the meter, enough for <b>about {lasts(bal / p.avg)}</b></> : "left on the meter"}
          </p>
        )}
      </section>

      <h2>Each day</h2>
      <Days key={range} d={d} p={p} month={range === "month"} />

      <div className="hx-more">
        <More title="Where the money went">
          {p.startBalance !== 0 && <Row label="On the meter at the start" value={tl(p.startBalance)} />}
          {p.topUpTotal > 0 && <Row label="You added" sub={paidNote(p.paidTotal, r2(p.paidTotal - p.topUpTotal))} value={`+${tl(p.topUpTotal)}`} />}
          {p.creditTotal > 0 && <Row label="Kıb-Tek added" sub="Small amounts you didn't pay" value={`+${tl(p.creditTotal)}`} />}
          <Row label="Electricity you used" sub={known.length ? `Counted over ${plural(knownDays, "day")}` : null} value={`−${tl(p.usedInSpan)}`} />
          {p.gone > 0 && <Row label="Gone when the balance ran out" sub="Part use, part fees. Kıb-Tek doesn't say how much of each." value={`−${tl(p.gone)}`} />}
          {Math.abs(p.other) >= 0.02 && <Row label="Not explained" sub="A reading may be missing" value={`${p.other > 0 ? "−" : "+"}${tl(Math.abs(p.other))}`} />}
          <Row label="Left now" value={`${tl(p.endBalance)} TL`} total />
        </More>

        <More title="Payments and fees" count={events.length}>
          {events.length === 0 && <Row label="Nothing in this period" />}
          {events.map((e) => (
            <Row key={e.kind + e.time} label={eventTitle(e)} value={`${e.amount >= 0 ? "+" : "−"}${tl(Math.abs(e.amount))}`}
              sub={<>{eventNote(e)}{e.note && <span>{e.note}</span>}<span>{fmtWhen(e.time, d.tz)}</span></>} />
          ))}
        </More>

        <More title="How this works">
          <dl className="hx-help">
            <dt>You pay first</dt><dd>Money you pay goes onto the meter, and electricity is taken from it. If it runs out, the power can be cut.</dd>
            <dt>Yesterday shows up today</dt><dd>Kıb-Tek takes each day's electricity off once, at about 2 AM the next morning.</dd>
            <dt>Some days have no figure</dt><dd>If Kıb-Tek adds money or takes a fee at the same time, the two get mixed and your use can't be seen. Those days are left out of the average.</dd>
            <dt>Why lira</dt><dd>Kıb-Tek only shares the balance in TL, not the units of electricity.</dd>
          </dl>
        </More>
      </div></>}
    </>
  );
}

const paidNote = (paid, cleared) => (cleared > 0 ? `Paid ${tl(paid)}. ${tl(cleared)} of it cleared what was owed.` : `Paid ${tl(paid)}`);
const eventTitle = (e) => (e.kind === "topup" ? "You added" : e.kind === "credit" ? "Kıb-Tek added" : "Kıb-Tek took");
const eventNote = (e) => {
  const text = e.kind === "topup" ? paidNote(e.paid, e.cleared)
    : e.kind === "credit" ? "You didn't pay this"
      : e.balance < 0 ? `Balance fell to ${tl(e.balance).replace("-", "−")}` : "Just before the balance ran out";
  return <span>{text}</span>;
};
