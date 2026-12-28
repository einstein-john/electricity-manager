"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { derive, fmtWhen } from "../lib/derive.js";
import Now from "./Now.js";
import History from "./History.js";
import { PostpaidNow, PostpaidHistory } from "./postpaid.js";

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
  const refresh = <button className={`icon-btn ${loading ? "spin" : ""}`} onClick={load} aria-label="Refresh"><Refresh /></button>;

  if (locked) return <PinScreen onUnlock={load} />;

  const lock = async () => { await fetch("/api/logout", { method: "POST" }); setLocked(true); setData(null); };

  return (
    <>
      <main className="app">
        {error && <div className="err-box">Couldn't load data: {error}</div>}
        {!d && !error && <p className="updated">Loading…</p>}
        {d && tab === "now" && !postpaid && <Now d={d} data={data} theme={theme} refresh={refresh} />}
        {d && tab === "now" && postpaid && <PostpaidNow data={data} tz={d.tz} theme={theme} refresh={refresh} />}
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
const Gauge = () => <svg width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M12 13V7" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="14" r="2" fill="var(--bg)" /></svg>;
const LockIcon = () => <S width="26" height="26"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></S>;
const Backspace = () => <S width="28" height="28"><path d="M21 5H8l-6 7 6 7h13a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1Z" /><path d="m12 9 6 6M18 9l-6 6" /></S>;
const Arrow = () => <S width="28" height="28" strokeWidth="2.5"><path d="M5 12h14M13 6l6 6-6 6" /></S>;
const Clock = () => <S width="26" height="26"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></S>;
