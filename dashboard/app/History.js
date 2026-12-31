"use client";

// History tab, written for someone who knows nothing about the account: one answer first
// ("you use about X a day"), then a chart, and everything detailed behind a tap.
import { useMemo, useState } from "react";
import { period, fmtWhen } from "../lib/derive.js";
import { t } from "../lib/i18n.js";
import { Days, Months, More, Row, split, tl, r2, days, lasts } from "./parts.js";
import { rich } from "./rich.js";


export default function History({ d, months, theme, people }) {
  const [range, setRange] = useState("week");
  const p = useMemo(() => period(d, range), [d, range]);
  const known = p.bars.filter((b) => b.value !== null);
  const knownDays = known.reduce((n, b) => n + b.covers, 0);
  // Months only once there are two to compare.
  const views = months.length > 1 ? ["week", "month", "year"] : ["week", "month"];
  const year = range === "year" && months.length > 1;
  const [int, dec] = split(p.avg);
  const bal = d.latest?.balance ?? null;
  const since = Date.now() - (range === "week" ? 7 : 30) * 24 * 3600e3;
  const events = [
    ...d.topUps.map((u) => ({ ...u, kind: "topup" })),
    ...d.adjustments.map((a) => ({ ...a, t: Date.parse(a.time) })),
  ].filter((e) => e.t > since).sort((a, b) => b.t - a.t);

  return (
    <>
      <div className="top"><h1>{t("History")}</h1>{theme}</div>
      {people}
      <div className="seg">
        {views.map((r) => (
          <button key={r} className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setRange(r)}>{r === "week" ? t("Week") : r === "month" ? t("Month") : t("Year")}</button>
        ))}
      </div>

      {year && <><h2>{t("Each month")}</h2><Months list={months} /></>}
      {!year && <><section className="balance hx-hero">
        {known.length > 0 ? (
          <>
            <div className="label">{t("You use about")}</div>
            <div className="big">{int}<small>{dec}</small><span className="unit">TL</span></div>
            <p className="hx-lead">{t("of electricity a day")}</p>
          </>
        ) : <p className="hx-lead">{t("No full day recorded yet. Your first daily figure shows up the morning after.")}</p>}
        {bal !== null && (
          <p className="hx-left">
            {bal < 0 ? rich("<b>{amount} TL</b> on the meter. That means money is owed.", { amount: tl(bal) })
              : p.avg > 0 ? rich("<b>{amount} TL</b> left on the meter, enough for <b>about {time}</b>", { amount: tl(bal), time: lasts(bal / p.avg) })
                : rich("<b>{amount} TL</b> left on the meter", { amount: tl(bal) })}
          </p>
        )}
      </section>

      <h2>{t("Each day")}</h2>
      <Days key={range} d={d} p={p} month={range === "month"} />

      <div className="hx-more">
        <More title={t("Where the money went")}>
          {p.startBalance !== 0 && <Row label={t("On the meter at the start")} value={tl(p.startBalance)} />}
          {p.topUpTotal > 0 && <Row label={t("You added")} sub={paidNote(p.paidTotal, r2(p.paidTotal - p.topUpTotal))} value={`+${tl(p.topUpTotal)}`} />}
          {p.creditTotal > 0 && <Row label={t("Kıb-Tek added")} sub={t("Small amounts you didn't pay")} value={`+${tl(p.creditTotal)}`} />}
          <Row label={t("Electricity you used")} sub={known.length ? t("Counted over {days}", { days: days(knownDays) }) : null} value={`−${tl(p.usedInSpan)}`} />
          {p.gone > 0 && <Row label={t("Gone when the balance ran out")} sub={t("Part use, part fees. Kıb-Tek doesn't say how much of each.")} value={`−${tl(p.gone)}`} />}
          {Math.abs(p.other) >= 0.02 && <Row label={t("Not explained")} sub={t("A reading may be missing")} value={`${p.other > 0 ? "−" : "+"}${tl(Math.abs(p.other))}`} />}
          <Row label={t("Left now")} value={`${tl(p.endBalance)} TL`} total />
        </More>

        <More title={t("Payments and fees")} count={events.length}>
          {events.length === 0 && <Row label={t("Nothing in this period")} />}
          {events.map((e) => (
            <Row key={e.kind + e.time} label={eventTitle(e)} value={`${e.amount >= 0 ? "+" : "−"}${tl(Math.abs(e.amount))}`}
              sub={<>{eventNote(e)}{e.note && <span>{e.note}</span>}<span>{fmtWhen(e.time, d.tz)}</span></>} />
          ))}
        </More>

        <More title={t("How this works")}>
          <dl className="hx-help">
            <dt>{t("You pay first")}</dt><dd>{t("Money you pay goes onto the meter, and electricity is taken from it. If it runs out, the power can be cut.")}</dd>
            <dt>{t("Yesterday shows up today")}</dt><dd>{t("Kıb-Tek takes each day's electricity off once, at about 2 AM the next morning.")}</dd>
            <dt>{t("Some days have no figure")}</dt><dd>{t("If Kıb-Tek adds money or takes a fee at the same time, the two get mixed and your use can't be seen. Those days are left out of the average.")}</dd>
            <dt>{t("Why lira")}</dt><dd>{t("Kıb-Tek only shares the balance in TL, not the units of electricity.")}</dd>
          </dl>
        </More>
      </div></>}
    </>
  );
}

const paidNote = (paid, cleared) => (cleared > 0 ? t("Paid {paid}. {cleared} of it cleared what was owed.", { paid: tl(paid), cleared: tl(cleared) }) : t("Paid {paid}", { paid: tl(paid) }));
const eventTitle = (e) => (e.kind === "topup" ? t("You added") : e.kind === "credit" ? t("Kıb-Tek added") : t("Kıb-Tek took"));
const eventNote = (e) => {
  const text = e.kind === "topup" ? paidNote(e.paid, e.cleared)
    : e.kind === "credit" ? t("You didn't pay this")
      : e.balance < 0 ? t("Balance fell to {amount}", { amount: tl(e.balance).replace("-", "−") }) : t("Just before the balance ran out");
  return <span>{text}</span>;
};
