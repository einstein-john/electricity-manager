"use client";

// Pieces the Now and History tabs share.
import { useEffect, useRef, useState } from "react";
import { billedDay } from "../lib/derive.js";
import { lang, locale, num, t } from "../lib/i18n.js";

export const tl = (n) => (n === null || n === undefined ? "–" : num(n.toFixed(2)));
// The same in two parts, for the big figure: "12" and ".50".
export const split = (n) => { const s = tl(n ?? 0); return [s.slice(0, -3), s.slice(-3)]; };
export const r2 = (n) => Math.round(n * 100) / 100;
const fmtDay = (at, tz) => new Intl.DateTimeFormat(locale(), { timeZone: tz, weekday: "long", day: "numeric", month: "short" }).format(new Date(at));
export const days = (n) => (n === 1 ? t("1 day") : t("{n} days", { n }));
const hours = (n) => (n === 1 ? t("1 hour") : t("{n} hours", { n }));
// Hours below two days, days above.
export const lasts = (n) => (n < 2 ? hours(Math.round(n * 24)) : days(Math.round(n)));

// The daily chart plus one sentence about the picked day.
export function Days({ d, p, month = false }) {
  const [picked, setPicked] = useState(null);
  const day = p.bars.find((b) => b.key === picked) || null;
  // A month's bars are too thin to tap precisely, so arrows step through the days that have something to say.
  const stops = p.bars.filter((b) => b.value !== null || b.unknown || b.pending);
  const at = stops.findIndex((b) => b.key === picked);
  return (
    <>
      <DayChart bars={p.bars} picked={picked} onPick={(k) => setPicked(k === picked ? null : k)} month={month} />
      <div className="hx-detail" aria-live="polite">
        <div>{day ? <><b>{fmtDay(day.t, d.tz)}</b><span>{explain(day, d, p)}</span></> : <span>{month ? t("Use the arrows to look at each day.") : t("Tap a day to see more.")}</span>}</div>
        {month && stops.length > 0 && (
          <div className="hx-step">
            <button aria-label={t("Earlier day")} disabled={at === 0} onClick={() => setPicked(stops[at < 0 ? stops.length - 1 : at - 1].key)}><Arrow flip /></button>
            <button aria-label={t("Later day")} disabled={at < 0 || at === stops.length - 1} onClick={() => setPicked(stops[at + 1].key)}><Arrow /></button>
          </div>
        )}
      </div>
    </>
  );
}

// One plain sentence about a day.
function explain(b, d, p) {
  if (b.pending) return t("Not known yet. Kıb-Tek takes it off at about 2 AM the next morning.");
  if (b.unknown) {
    const st = d.steps.filter((s) => billedDay(s, d.tz) === b.key);
    const credit = r2(st.reduce((n, s) => n + s.credit, 0));
    if (st.some((s) => s.charge > 0)) return t("Can't tell. The balance ran out, so use and fees are mixed together.");
    if (credit > 0) return t("Can't tell. The balance went up by {amount} TL overnight, which hides what you used.", { amount: tl(credit) });
    return t("Can't tell. The app started partway through this day.");
  }
  if (b.value === null) return t("Nothing recorded. The app wasn't running yet.");
  if (b.covers > 1) return t("{amount} TL, but this covers {n} days because an update was missed.", { amount: tl(b.value), n: b.covers });
  const ratio = p.avg > 0 ? b.value / p.avg : 1;
  const amount = tl(b.value);
  if (ratio > 1.15) return t("You used {amount} TL, more than your daily average.", { amount });
  if (ratio < 0.85) return t("You used {amount} TL, less than your daily average.", { amount });
  return t("You used {amount} TL, about the same as your daily average.", { amount });
}

// One bar per month, showing the average day so months of different length compare fairly.
export function Months({ list }) {
  const [picked, setPicked] = useState(null);
  const max = Math.max(...list.map((m) => m.avg), 0.01);
  const top = list.reduce((a, b) => (b.avg > a.avg ? b : a));
  const m = list.find((x) => x.key === picked) || null;
  const name = (x, month) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", month, ...(month === "long" ? { year: "numeric" } : {}) }).format(x.t);
  return (
    <>
      <div className="hx-chart">
        {list.map((x) => (
          <button key={x.key} className={`hx-day ${picked === x.key ? "on" : ""}`} aria-pressed={picked === x.key} aria-label={t("{month}, {amount} TL a day", { month: name(x, "long"), amount: tl(x.avg) })} onClick={() => setPicked(picked === x.key ? null : x.key)}>
            <span className="hx-plot">
              <span className="hx-val">{list.length > 7 ? Math.round(x.avg) : tl(x.avg)}</span>
              <span className={`hx-bar ${x === top ? "top" : ""}`} style={{ height: `${Math.max(2, (x.avg / max) * 82)}%` }} />
            </span>
            <span className="hx-lab">{name(x, list.length > 7 ? "narrow" : "short")}</span>
          </button>
        ))}
      </div>
      <div className="hx-key"><span><i className="top" />{t("Highest month")}</span></div>
      <div className="hx-detail" aria-live="polite">
        <div>{m ? <><b>{name(m, "long")}</b><span>{t("You used about {avg} TL a day. That's {total} TL over the {days} we could count.", { avg: tl(m.avg), total: tl(m.total), days: days(m.days) })}</span></> : <span>{t("TL a day, on average. Tap a month to see more.")}</span>}</div>
      </div>
    </>
  );
}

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
          const text = none ? (b.pending ? t("not known yet") : b.unknown ? t("can't tell") : t("nothing recorded")) : `${tl(b.value)} TL`;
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
        {top && <span><i className="top" />{t("Highest day")}</span>}
        {hasGap && <span><i className="gap" />{t("Can't tell")}</span>}
        {hasPending && <span><i className="wait" />{t("Not in yet")}</span>}
      </div>
    </>
  );
}

const Arrow = ({ flip }) => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={flip ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} /></svg>;

export function Row({ label, sub, value, total }) {
  return <div className={`hx-row ${total ? "total" : ""}`}><div><div>{label}</div>{sub && <small>{sub}</small>}</div>{value && <b>{value}</b>}</div>;
}

// Always starts closed, so the page opens calm every time.
export function More({ title, count, children }) {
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

// Opens Kıb-Tek's own payment page in a new tab with the number already entered. It's the same
// form their site sends; paying happens entirely there.
export function PayLink({ account, type }) {
  return (
    <form method="post" action={`https://online.kibtek.com/?lang=${lang()}&t=${type}`} target="_blank" rel="noopener">
      <input type="hidden" name="sAccNo" value={account} />
      <button className="primary">{type === "postpaid" ? t("Pay on Kıb-Tek") : t("Top up on Kıb-Tek")}</button>
    </form>
  );
}

// The top of a page that opens from another one: an arrow back and the title.
export function BackTop({ title, label, onBack }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []); // so a screen reader says where it is
  return (
    <div className="top"><button type="button" className="back" aria-label={label} onClick={onBack}><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg></button><h1 ref={heading} tabIndex={-1}>{title}</h1></div>
  );
}

// On or off, changed at once.
export const Switch = ({ label, on, disabled, onClick }) => (
  <button type="button" className="switch" role="switch" aria-checked={Boolean(on)} aria-label={label} disabled={disabled} onClick={onClick}><i /></button>
);

// One row in a settings list.
export const Item = ({ icon, title, sub, right }) => (
  <div className="item"><span className="ic">{icon}</span>
    <div className="grow"><div className="t">{title}</div>{sub && <div className="sub">{sub}</div>}</div>
    <div className="right">{right}</div></div>
);
