"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { derive, period, fmtLeft, fmtWhen, ago } from "../lib/derive.js";
import { PostpaidNow, PostpaidHistory } from "./postpaid.js";

const signed = (n) => `${n < 0 ? "−" : "+"}${Math.abs(n).toFixed(2)}`;
const r2 = (n) => Math.round(n * 100) / 100;
const tl = (n) => (n === null || n === undefined ? "–" : n.toFixed(2));

export default function Page() {
  const [tab, setTab] = useState("now");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [dark, setDark] = useState(false);
  const [locked, setLocked] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/data", { cache: "no-store" });
      if (r.status === 401) { setLocked(true); setData(null); return; }
      setLocked(false);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setData(j); setError(null);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    setDark(document.documentElement.dataset.theme === "dark");
    const h = location.hash.slice(1);
    if (["now", "history", "alerts"].includes(h)) setTab(h);
  }, [load]);
  const go = (t) => { setTab(t); history.replaceState(null, "", `#${t}`); window.scrollTo(0, 0); };

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "";
    try { localStorage.theme = next ? "dark" : "light"; } catch {}
  };

  const d = useMemo(() => (data ? derive(data, Date.now(), { payments: data.corrections?.payments || [], chargeAt: data.corrections?.chargeAt || [] }) : null), [data]);
  const postpaid = data?.type === "postpaid";
  const theme = <ThemeBtn dark={dark} onClick={toggleTheme} />;

  if (locked) return <PinScreen onUnlock={load} />;

  const lock = async () => { await fetch("/api/logout", { method: "POST" }); setLocked(true); setData(null); };

  return (
    <>
      <main className="app">
        {error && <div className="err-box">Couldn't load data: {error}</div>}
        {!d && !error && <p className="updated">Loading…</p>}
        {d && tab === "now" && !postpaid && <Now d={d} data={data} theme={theme} onRefresh={load} loading={loading} />}
        {d && tab === "now" && postpaid && <PostpaidNow data={data} tz={d.tz} theme={theme} refresh={<button className={`icon-btn ${loading ? "spin" : ""}`} onClick={load} aria-label="Refresh"><Refresh /></button>} />}
        {d && tab === "history" && !postpaid && <History d={d} theme={theme} />}
        {d && tab === "history" && postpaid && <PostpaidHistory data={data} tz={d.tz} theme={theme} />}
        {d && tab === "alerts" && <Alerts d={d} data={data} theme={theme} onSent={load} onLock={lock} />}
      </main>
      <nav className="nav"><div className="nav-in">
        <NavBtn id="now" tab={tab} setTab={go} label="Now" icon={<Bolt />} />
        <NavBtn id="history" tab={tab} setTab={go} label="History" icon={<Bars />} />
        <NavBtn id="alerts" tab={tab} setTab={go} label="Alerts" icon={<Bell />} />
      </div></nav>
    </>
  );
}

function Now({ d, data, theme, onRefresh, loading }) {
  const bal = d.latest?.balance ?? 0;
  const [int, dec] = bal.toFixed(2).split(".");
  const low = d.limit !== null && bal <= d.limit;
  const diff = d.limit !== null ? Math.abs(bal - d.limit).toFixed(2) : null;
  const st = data.status || {};
  // Kıb-Tek deducts once a day, so the Now page shows one bar per day for the last week.
  const week = period(d, "week");
  const bars = week.bars;
  const vals = bars.map((b) => b.value).filter((v) => v !== null);
  const peak = vals.length ? Math.max(...vals) : null;
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const lowV = vals.length ? Math.min(...vals) : null;

  return (
    <>
      <div className="top">
        <div className="status"><span className={`dot ${data.status?.lastOk === false ? "off" : ""}`} />{data.status?.lastOk === false ? "Meter unreachable" : "Meter active"}</div>
        <div className="icons">
          <button className={`icon-btn ${loading ? "spin" : ""}`} onClick={onRefresh} aria-label="Refresh"><Refresh /></button>
          {theme}
        </div>
      </div>

      <section className="balance">
        <div className="label">Balance</div>
        <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
        <div className="track">
          <div className={`fill ${low ? "low" : ""}`} style={{ width: `${d.fill * 100}%` }} />
          {d.limitMark !== null && <div className="mark" style={{ left: `${d.limitMark * 100}%` }} />}
        </div>
        <div className="track-meta">
          {diff !== null ? <span className={low ? "warn" : ""}>{diff} {low ? "below" : "above"} limit</span> : <span />}
          {d.limit !== null && <span>Limit {d.limit}</span>}
        </div>
      </section>

      <div className="stats">
        <Stat label="Daily avg" value={tl(week.avg || null)} sub="TL / day" />
        <Stat label="Yesterday" value={d.yesterday === "unknown" ? "?" : tl(d.yesterday)} sub={d.yesterday === null ? "after ~2 AM" : d.yesterday === "unknown" ? "hidden by a credit" : "TL used"} />
        <Stat label="Left" value={fmtLeft(week.avg > 0 ? (bal / week.avg) * 24 : d.hoursLeft)} sub="at this rate" />
      </div>

      <h2>Alerts</h2>
      <div className="list">
        <div className="item">
          <span className="ic"><Telegram /></span>
          <div className="grow"><div className="t">{st.lastSent ? "Telegram sent" : "Nothing sent yet"}</div>
            <div className="sub">{st.lastSent ? `${st.lastSent.low ? "Low balance notice" : "Scheduled report"} · ${fmtWhen(st.lastSent.at, d.tz)}` : "Reports go out every 6 hours"}</div></div>
          {st.lastSent && <span className="accent"><Check /></span>}
        </div>
        <div className="item">
          <span className="ic">{st.lastError ? <span className="accent"><Warn /></span> : <CircleCheck />}</span>
          <div className="grow"><div className="t">{st.lastError ? "Last run had an error" : "No errors"}</div>
            <div className="sub">{st.lastError || "All channels healthy"}</div></div>
        </div>
      </div>

      <div className="row-head"><h2>Last 7 days</h2><span>TL / day</span></div>
      <BarChart bars={bars} highlight={1} labelEvery={1} />
      <DayNote p={week} />
      <div className="mini"><span>Peak <b>{tl(peak)}</b></span><span>Avg <b>{tl(avg)}</b></span><span>Low <b>{tl(lowV)}</b></span></div>
      <div className="updated">{ago(d.latest?.time)}</div>
    </>
  );
}

// History: one headline (what you used), one money in/out summary that adds up to the balance,
// the chart, then the per-day list and every payment/adjustment in one place.
function History({ d, theme }) {
  const [range, setRange] = useState("week");
  const p = useMemo(() => period(d, range), [d, range]);
  const [int, dec] = p.total.toFixed(2).split(".");
  const knownDays = p.bars.filter((b) => b.value !== null).length;
  const days = range === "day" ? [] : [...p.bars].filter((b) => b.value !== null || b.unknown || b.pending).reverse();
  const span = range === "day" ? 24 : range === "week" ? 24 * 7 : 24 * 30;
  const since = Date.now() - span * 3600e3;
  const events = [
    ...d.topUps.map((t) => ({ ...t, kind: "topup" })),
    ...d.adjustments.map((a) => ({ ...a, t: Date.parse(a.time) })),
  ].filter((e) => e.t > since).sort((a, b) => b.t - a.t);
  const hasFlow = range !== "day" && (p.topUpTotal > 0 || p.creditTotal > 0 || p.gone > 0 || p.usedInSpan > 0);
  const cleared = r2(p.paidTotal - p.topUpTotal);

  return (
    <>
      <div className="top"><h1>History</h1>{theme}</div>
      <div className="seg">
        {["day", "week", "month"].map((r) => (
          <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>{r[0].toUpperCase() + r.slice(1)}</button>
        ))}
      </div>

      <section className="balance" style={{ marginTop: 40 }}>
        <div className="label">Used · {p.title.toLowerCase()}</div>
        <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
        <div className="hero-sub">
          {range === "day"
            ? `${tl(p.avg)} TL / hour on average`
            : knownDays ? `${tl(p.avg)} TL / day on average · ${knownDays} of ${p.bars.length} days known` : "No full days recorded yet"}
        </div>
      </section>

      {hasFlow && (
        <section className="flow">
          <h2>Money in and out</h2>
          {p.startBalance !== 0 && <div className="flow-row"><span>Balance at the start</span><b>{tl(p.startBalance)}</b></div>}
          {p.topUpTotal > 0 && <div className="flow-row"><span>Topped up<small>{cleared > 0 ? `Paid ${tl(p.paidTotal)}, ${tl(cleared)} cleared negative balance` : "Paid"}</small></span><b className="pos">+{tl(p.topUpTotal)}</b></div>}
          {p.creditTotal > 0 && <div className="flow-row"><span>Credits from Kıb-Tek<small>Not payments</small></span><b className="pos">+{tl(p.creditTotal)}</b></div>}
          <div className="flow-row"><span>Used</span><b>−{tl(p.usedInSpan)}</b></div>
          {p.gone > 0 && <div className="flow-row"><span>Gone before a cut-off<small>Usage or charges, split unknown</small></span><b>−{tl(p.gone)}</b></div>}
          {Math.abs(p.other) >= 0.02 && <div className="flow-row"><span>Not matched<small>A reading may be missing</small></span><b>{p.other > 0 ? "−" : "+"}{tl(Math.abs(p.other))}</b></div>}
          <div className="flow-row total"><span>Balance now</span><b>{tl(p.endBalance)} TL</b></div>
        </section>
      )}

      <div className="row-head"><h2>{range === "day" ? "By hour" : "By day"}</h2><span>TL</span></div>
      <BarChart bars={p.bars} highlight={1} labelEvery={range === "month" ? 5 : range === "day" ? 6 : 1} tall />
      {range !== "day" && <DayNote p={p} />}

      {days.length > 0 && (
        <Collapsible title="Daily usage" summary={`${days.length} days`}>
          {days.map((b) => (
            <div className="item" key={b.key}>
              <div className="grow t" style={{ fontWeight: 400 }}>{fmtDay(b.t, d.tz)}</div>
              <div className={`right ${b.value === null ? "" : "strong"}`}>{b.pending ? "Shows tomorrow ~2 AM" : b.unknown ? "Unknown" : `${tl(b.value)} TL`}{b.covers > 1 && <div className="sub">covers {b.covers} days</div>}</div>
            </div>
          ))}
        </Collapsible>
      )}

      <Collapsible title="Payments & adjustments" summary={events.length ? `${events.length}` : "None"}>
        {events.length === 0 && <div className="item"><div className="sub">Nothing in this period</div></div>}
        {events.map((e) => {
          const pos = e.kind === "topup" || e.kind === "credit";
          const title = e.kind === "topup" ? "Top-up" : e.kind === "credit" ? "Credit from Kıb-Tek" : "Kıb-Tek charge";
          const detail = e.kind === "topup"
            ? (e.cleared > 0 ? `Paid ${tl(e.paid)}, ${tl(e.cleared)} cleared negative balance` : null)
            : e.kind === "charge" ? "Balance went negative / cut-off" : "Not a payment";
          return (
            <div className="item ev" key={e.kind + e.time}>
              <div className="grow">
                <div className="ev-top"><span className="t">{title}</span><span className={`amt ${pos ? "pos" : "neg"}`}>{pos ? "+" : "−"}{tl(Math.abs(e.amount))}</span></div>
                {detail && <div className="sub">{detail}</div>}
                {e.note && <div className="sub">{e.note}</div>}
                <div className="sub">{fmtWhen(e.time, d.tz)}{e.balance !== null && e.balance !== undefined ? ` · balance ${tl(e.balance)}` : ""}</div>
              </div>
            </div>
          );
        })}
      </Collapsible>
    </>
  );
}


function Alerts({ d, data, theme, onSent, onLock }) {
  const [state, setState] = useState({ busy: false, msg: null, err: false });
  const st = data.status || {};
  const postpaid = data.type === "postpaid";
  const send = async () => {
    setState({ busy: true, msg: null, err: false });
    try {
      const r = await fetch("/api/send", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (r.status === 429) throw new Error(j.error || "Sent recently. Try again in a few minutes.");
      if (!r.ok) throw new Error(j.error || `Failed (HTTP ${r.status})`);
      if (!j.sent?.length) throw new Error(j.errors?.[0] || "Nothing was sent");
      setState({ busy: false, msg: postpaid ? "Sent." : `Sent. Balance ${tl(j.balance)} TL.`, err: false });
      onSent();
    } catch (e) { setState({ busy: false, msg: e.message, err: true }); }
  };

  return (
    <>
      <div className="top"><h1>Alerts</h1>{theme}</div>
      <div className="send-wrap">
        <button className="send" onClick={send} disabled={state.busy}>
          <BellFill /><span>{state.busy ? "Sending…" : "Send alert"}</span>
        </button>
      </div>
      <p className={`hint ${state.err ? "err" : ""}`}>{state.msg || "Tap to send a Telegram report now."}</p>

      <div className="list" style={{ marginTop: 40 }}>
        <div className="item"><span className="ic"><Telegram /></span>
          <div className="grow"><div className="t">Telegram</div><div className="sub">Delivery channel</div></div>
          <div className="right">{data.channels?.telegram ? "Connected" : "Not set up"}</div></div>
        <div className="item"><span className="ic"><Gauge /></span>
          <div className="grow"><div className="t">{postpaid ? "Cut-off limit" : "Warning limit"}</div><div className="sub">{postpaid ? "Power is cut when overdue bills pass this" : "Alert sounds below this balance"}</div></div>
          <div className="right strong">{(postpaid ? data.cutoffTl : d.limit) ?? "–"}</div></div>
        <div className="item"><span className="ic"><Clock /></span>
          <div className="grow"><div className="t">Last alert</div><div className="sub">{postpaid ? "Bill or meter notice" : "Low balance notice"}</div></div>
          <div className="right">{fmtWhen(postpaid ? st.lastAlertAt : st.lastLowAlertAt, d.tz)}</div></div>
        <div className="item"><span className="ic"><Clock /></span>
          <div className="grow"><div className="t">Last report</div><div className="sub">{st.lastSent?.manual ? "Sent from here" : postpaid ? "When something changes" : "Every 6 hours"}</div></div>
          <div className="right">{fmtWhen(st.lastSent?.at, d.tz)}</div></div>
        <button className="item" style={{ width: "100%", textAlign: "left" }} onClick={onLock}>
          <span className="ic"><LockIcon /></span>
          <div className="grow"><div className="t">Lock dashboard</div><div className="sub">Ask for the PIN again on this device</div></div>
        </button>
      </div>
    </>
  );
}

// In-app PIN keypad. The PIN is checked on the server; 10 wrong tries block this IP.
function PinScreen({ onUnlock }) {
  const [pin, setPin] = useState("");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [shake, setShake] = useState(false);

  const submit = useCallback(async (value) => {
    if (!value || busy || blocked) return;
    setBusy(true);
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin: value }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { setMsg(null); onUnlock(); return; }
      setPin(""); setShake(true); setTimeout(() => setShake(false), 400);
      if (r.status === 403) { setBlocked(true); setMsg("Too many wrong tries. This device is blocked."); }
      else if (r.status === 401) setMsg(`Wrong PIN · ${j.remaining} ${j.remaining === 1 ? "try" : "tries"} left`);
      else setMsg(j.error || "Something went wrong");
    } finally { setBusy(false); }
  }, [busy, blocked, onUnlock]);

  const press = useCallback((k) => {
    if (blocked || busy) return;
    if (k === "del") return setPin((p) => p.slice(0, -1));
    if (k === "ok") return submit(pin);
    setPin((p) => (p.length < 12 ? p + k : p));
  }, [blocked, busy, pin, submit]);

  useEffect(() => {
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("del");
      else if (e.key === "Enter") press("ok");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "ok"];
  return (
    <main className="app pin">
      <div className="pin-logo"><Bolt size={34} /></div>
      <h1 className="pin-title">{blocked ? "Blocked" : "Enter PIN"}</h1>
      <div className={`pin-dots ${shake ? "shake" : ""}`} aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
      </div>
      <p className={`pin-msg ${msg ? "err" : ""}`}>{msg || "VoltWise is locked"}</p>
      <div className="keypad">
        {keys.map((k) => (
          <button key={k} className={`key ${k === "ok" ? "key-ok" : ""} ${k === "del" ? "key-fn" : ""}`} onClick={() => press(k)} disabled={blocked || (k === "ok" && (!pin || busy))} aria-label={k === "del" ? "Delete" : k === "ok" ? "Unlock" : k}>
            {k === "del" ? <Backspace /> : k === "ok" ? (busy ? "…" : <Arrow />) : k}
          </button>
        ))}
      </div>
    </main>
  );
}

// Section that starts collapsed so long lists don't take over the page. Remembers its state.
// Explains the chart's markers. Kıb-Tek takes each day's usage off early the next morning.
function DayNote({ p }) {
  const parts = ["Each bar is the day the electricity was used (Kıb-Tek takes it off at ~2 AM the next morning)."];
  if (p.pendingDays) parts.push("… = not taken off yet.");
  if (p.unknownDays) parts.push("? = hidden by a credit or charge.");
  if (p.multiDay.length) parts.push(`A missed update means ${p.multiDay.map((b) => b.label).join(", ")} covers more than one day.`);
  return <div className="note">{parts.join(" ")}</div>;
}

function Collapsible({ title, summary, children }) {
  const key = `vw_open_${title}`;
  const [open, setOpen] = useState(false);
  useEffect(() => { try { setOpen(localStorage[key] === "1"); } catch {} }, [key]);
  const toggle = () => setOpen((o) => { try { localStorage[key] = o ? "0" : "1"; } catch {} return !o; });
  return (
    <section>
      <button className="coll-head" onClick={toggle} aria-expanded={open}>
        <h2>{title}</h2>
        <span className="coll-sum">{summary}<span className={`chev ${open ? "up" : ""}`}><Chevron /></span></span>
      </button>
      {open && <div className="list">{children}</div>}
    </section>
  );
}

function Stat({ label, value, sub }) {
  return <div><div className="label" style={{ fontSize: 18 }}>{label}</div><div className="v">{value}</div>{sub && <div className="s">{sub}</div>}</div>;
}

// Plain SVG bars: grey, with the top `highlight` values in the accent colour.
function BarChart({ bars, highlight = 2, labelEvery = 1, tall = false }) {
  const W = 360, Hh = tall ? 220 : 160, left = 34, bottom = 22;
  const vals = bars.map((b) => b.value ?? 0);
  const max = niceMax(Math.max(...vals, 0.01));
  const top = [...vals].sort((a, b) => b - a).slice(0, highlight).filter((v) => v > 0);
  const slot = (W - left) / bars.length;
  const bw = Math.max(3, slot * 0.62);
  const ticks = [0, max / 3, (2 * max) / 3, max];
  const y = (v) => Hh - bottom - (v / max) * (Hh - bottom - 6);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${Hh}`} role="img" aria-label="Usage chart">
        {ticks.map((t) => (
          <g key={t}><line className="grid" x1={left} x2={W} y1={y(t)} y2={y(t)} /><text x={left - 6} y={y(t) + 4} textAnchor="end">{fmtTick(t)}</text></g>
        ))}
        {bars.map((b, i) => {
          const v = b.value ?? 0;
          const x = left + i * slot + (slot - bw) / 2;
          const hot = top.includes(v) && v > 0;
          return (
            <g key={i}>
              {b.pending && <text className="unk" x={x + bw / 2} y={Hh - bottom - 6} textAnchor="middle">…<title>Shows after tomorrow's ~2 AM update</title></text>}
              {b.unknown && <text className="unk" x={x + bw / 2} y={Hh - bottom - 6} textAnchor="middle">?<title>Usage unknown this day</title></text>}
              {v > 0 && <rect x={x} y={y(v)} width={bw} height={Hh - bottom - y(v)} rx={1} fill={hot ? "var(--accent)" : "var(--bar)"}><title>{`${b.label ?? ""} ${v.toFixed(2)} TL`}</title></rect>}
              {b.label && i % labelEvery === 0 && <text x={x + bw / 2} y={Hh - 4} textAnchor="middle">{b.label}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = [1.2, 1.5, 2, 2.4, 3, 4, 5, 6, 8, 10].find((x) => n <= x) ?? 10;
  return step * p;
}
const fmtTick = (t) => (t === 0 ? "0" : t >= 10 ? Math.round(t) : t >= 1 ? t.toFixed(1) : t.toFixed(2)).toString();
const fmtDay = (t, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "short" }).format(new Date(t));

function NavBtn({ id, tab, setTab, label, icon }) {
  return <button className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{icon}<span>{label}</span></button>;
}
function ThemeBtn({ dark, onClick }) {
  return <button className="icon-btn" onClick={onClick} aria-label="Toggle dark mode">{dark ? <Sun /> : <Moon />}</button>;
}

// Icons (inline SVG, no icon library)
const S = (p) => <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p} />;
const Bolt = ({ size = 26 }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>;
const Bars = () => <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="10" width="4" height="10" rx="1.5" /><rect x="10" y="5" width="4" height="15" rx="1.5" /><rect x="16" y="8" width="4" height="12" rx="1.5" /></svg>;
const Bell = () => <S width="26" height="26"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></S>;
const BellFill = () => <svg width="56" height="56" viewBox="0 0 24 24" fill="#fff"><path d="M12 2a1.5 1.5 0 0 1 1.5 1.5v.7A6 6 0 0 1 18 10c0 5 2.5 7 2.5 7H3.5S6 15 6 10a6 6 0 0 1 4.5-5.8v-.7A1.5 1.5 0 0 1 12 2Zm-2.2 17h4.4a2.2 2.2 0 0 1-4.4 0Z" /></svg>;
const Refresh = () => <S><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M3 21v-5h5" /></S>;
const Moon = () => <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" /></svg>;
const Sun = () => <S><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></S>;
const Telegram = () => <svg width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="m6 11.6 10.6-4.2c.5-.2.9.1.8.8l-1.8 8.5c-.1.6-.5.7-1 .4l-2.8-2-1.3 1.3c-.2.2-.3.3-.6.3l.2-2.9 5.2-4.7c.2-.2 0-.3-.3-.1l-6.4 4-2.8-.9c-.6-.2-.6-.6.2-.9Z" fill="var(--bg)" /></svg>;
const Check = () => <S width="26" height="26" strokeWidth="2.5"><path d="m5 12 5 5L20 7" /></S>;
const CircleCheck = () => <S width="26" height="26"><circle cx="12" cy="12" r="10" /><path d="m8 12 3 3 5-6" /></S>;
const Warn = () => <S width="26" height="26"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></S>;
const Plus = () => <S width="26" height="26" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></S>;
const Gauge = () => <svg width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M12 13V7" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="14" r="2" fill="var(--bg)" /></svg>;
const LockIcon = () => <S width="26" height="26"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></S>;
const Backspace = () => <S width="28" height="28"><path d="M21 5H8l-6 7 6 7h13a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1Z" /><path d="m12 9 6 6M18 9l-6 6" /></S>;
const Arrow = () => <S width="28" height="28" strokeWidth="2.5"><path d="M5 12h14M13 6l6 6-6 6" /></S>;
const Minus = () => <S width="26" height="26" strokeWidth="2.5"><path d="M5 12h14" /></S>;
const Chevron = () => <S width="20" height="20" strokeWidth="2.25"><path d="m6 9 6 6 6-6" /></S>;
const Clock = () => <S width="26" height="26"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></S>;
