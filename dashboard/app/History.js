"use client";

// History tab, written for someone who knows nothing about the account: one answer first
// ("you use about X a day"), then a chart, and everything detailed behind a tap.
import { useMemo, useState } from "react";
import { period, billedDay, fmtWhen } from "../lib/derive.js";

const tl = (n) => (n === null || n === undefined ? "–" : n.toFixed(2));
const r2 = (n) => Math.round(n * 100) / 100;
const fmtDay = (t, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "short" }).format(new Date(t));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// Same rounding as the Now page: hours below two days, days above.
const lasts = (days) => (days < 2 ? plural(Math.round(days * 24), "hour") : plural(Math.round(days), "day"));

export default function History({ d, theme }) {
  const [range, setRange] = useState("week");
  const [picked, setPicked] = useState(null);
  const p = useMemo(() => period(d, range), [d, range]);
  const known = p.bars.filter((b) => b.value !== null);
  const knownDays = known.reduce((n, b) => n + b.covers, 0);
  const [int, dec] = tl(p.avg).split(".");
  const bal = d.latest?.balance ?? null;
  const day = p.bars.find((b) => b.key === picked) || null;
  const since = Date.now() - (range === "week" ? 7 : 30) * 24 * 3600e3;
  const events = [
    ...d.topUps.map((t) => ({ ...t, kind: "topup" })),
    ...d.adjustments.map((a) => ({ ...a, t: Date.parse(a.time) })),
  ].filter((e) => e.t > since).sort((a, b) => b.t - a.t);
  // A month's bars are too thin to tap precisely, so arrows step through the days that have something to say.
  const stops = p.bars.filter((b) => b.value !== null || b.unknown || b.pending);
  const at = stops.findIndex((b) => b.key === picked);
  const pick = (r) => { setRange(r); setPicked(null); };

  return (
    <>
      <div className="top"><h1>History</h1>{theme}</div>
      <div className="seg">
        {["week", "month"].map((r) => (
          <button key={r} className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => pick(r)}>{r === "week" ? "Week" : "Month"}</button>
        ))}
      </div>

      <section className="balance hx-hero">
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
      <DayChart bars={p.bars} picked={picked} onPick={(k) => setPicked(k === picked ? null : k)} month={range === "month"} />
      <div className="hx-detail" aria-live="polite">
        <div>{day ? <><b>{fmtDay(day.t, d.tz)}</b><span>{explain(day, d, p)}</span></> : <span>{range === "month" ? "Use the arrows to look at each day." : "Tap a day to see more."}</span>}</div>
        {range === "month" && stops.length > 0 && (
          <div className="hx-step">
            <button aria-label="Earlier day" disabled={at === 0} onClick={() => setPicked(stops[at < 0 ? stops.length - 1 : at - 1].key)}><Arrow flip /></button>
            <button aria-label="Later day" disabled={at < 0 || at === stops.length - 1} onClick={() => setPicked(stops[at + 1].key)}><Arrow /></button>
          </div>
        )}
      </div>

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
      </div>
    </>
  );
}

// One plain sentence about a day.
function explain(b, d, p) {
  if (b.pending) return "Not known yet. Kıb-Tek takes it off at about 2 AM the next morning.";
  if (b.unknown) {
    const st = d.steps.filter((s) => billedDay(s, d.tz) === b.key);
    const credit = r2(st.reduce((n, s) => n + s.credit, 0));
    if (st.some((s) => s.charge > 0)) return "Can't tell. The balance ran out, so use and fees are mixed together.";
    if (credit > 0) return `Can't tell. The balance went up by ${tl(credit)} TL overnight, which hides what you used.`;
    return "Can't tell. The app started partway through this day.";
  }
  if (b.value === null) return "Nothing recorded. The app wasn't running yet.";
  if (b.covers > 1) return `${tl(b.value)} TL, but this covers ${b.covers} days because an update was missed.`;
  const ratio = p.avg > 0 ? b.value / p.avg : 1;
  return `You used ${tl(b.value)} TL, ${ratio > 1.15 ? "more than" : ratio < 0.85 ? "less than" : "about the same as"} your daily average.`;
}

const paidNote = (paid, cleared) => (cleared > 0 ? `Paid ${tl(paid)}. ${tl(cleared)} of it cleared what was owed.` : `Paid ${tl(paid)}`);
const eventTitle = (e) => (e.kind === "topup" ? "You added" : e.kind === "credit" ? "Kıb-Tek added" : "Kıb-Tek took");
const eventNote = (e) => {
  const text = e.kind === "topup" ? paidNote(e.paid, e.cleared)
    : e.kind === "credit" ? "You didn't pay this"
      : e.balance < 0 ? `Balance fell to ${tl(e.balance).replace("-", "−")}` : "Just before the balance ran out";
  return <span>{text}</span>;
};

// Bars with the amount written on them, so there is no axis to read. A day we can't show is a
// dashed outline, never a zero.
function DayChart({ bars, picked, onPick, month }) {
  const max = Math.max(...bars.map((b) => b.value ?? 0), 0.01);
  const top = bars.reduce((m, b) => ((b.value ?? 0) > (m?.value ?? 0) ? b : m), null);
  const hasGap = bars.some((b) => b.unknown), hasPending = bars.some((b) => b.pending);
  return (
    <>
      <div className={`hx-chart ${month ? "month" : ""}`}>
        {bars.map((b, i) => {
          const none = b.value === null;
          const text = none ? (b.pending ? "not known yet" : b.unknown ? "can't tell" : "nothing recorded") : `${tl(b.value)} TL`;
          return (
            <button key={b.key} className={`hx-day ${picked === b.key ? "on" : ""}`} aria-pressed={picked === b.key} aria-label={`${b.label}, ${text}`} onClick={() => onPick(b.key)}>
              <span className="hx-plot">
                {!month && !none && <span className="hx-val">{tl(b.value)}</span>}
                {none
                  ? (b.unknown || b.pending) && <span className={`hx-gap ${b.pending ? "wait" : ""}`} />
                  : <span className={`hx-bar ${b === top ? "top" : ""}`} style={{ height: `${Math.max(2, (b.value / max) * 82)}%` }} />}
              </span>
              <span className="hx-lab">{!month || (bars.length - 1 - i) % 7 === 0 ? b.label : ""}</span>
            </button>
          );
        })}
      </div>
      <div className="hx-key">
        {top && <span><i className="top" />Highest day</span>}
        {hasGap && <span><i className="gap" />Can't tell</span>}
        {hasPending && <span><i className="wait" />Not in yet</span>}
      </div>
    </>
  );
}

const Arrow = ({ flip }) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={flip ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} /></svg>;

function Row({ label, sub, value, total }) {
  return <div className={`hx-row ${total ? "total" : ""}`}><div><div>{label}</div>{sub && <small>{sub}</small>}</div>{value && <b>{value}</b>}</div>;
}

// Always starts closed, so the page opens calm every time.
function More({ title, count, children }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="hx-sec">
      <button className="hx-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{title}</span>
        <span className="hx-count">{count > 0 && count}<svg className={`chev ${open ? "up" : ""}`} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></span>
      </button>
      {open && <div className="hx-body">{children}</div>}
    </section>
  );
}
