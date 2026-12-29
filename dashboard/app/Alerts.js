"use client";

// Alerts tab: send a report now, and this person's settings.
import { useEffect, useState } from "react";
import { fmtWhen } from "../lib/derive.js";
import { api } from "./api.js";
import { useAction } from "./account.js";
import Telegram from "./Telegram.js";
import { Item, tl } from "./parts.js";

export default function Alerts({ d, data, push, theme, onChanged, onChangeMeter, onSignOut, onDelete, onReport }) {
  const [msg, setMsg] = useState(null);
  const send = useAction();
  const st = data.status || {};
  const postpaid = data.type === "postpaid";
  const tg = data.telegram || {}; // missing for a moment if the app is updated before the Worker
  const telegram = data.channels.telegram && tg.state !== "broken";
  const where = telegram ? "on Telegram" : "by email";
  const told = push.state === "on" ? `${where} and with a notification` : where; // alerts go to both
  const sendNow = () => { setMsg(null); send.run(async () => {
    const j = await api("POST", "send", {});
    if (!j.sent?.length) throw new Error(j.errors?.[0] || "Nothing was sent");
    const missed = telegram && !j.sent.includes("telegram") ? " It went by email, because Telegram didn't take it." : "";
    setMsg((postpaid ? "Sent." : `Sent. Balance ${tl(j.balance)} TL.`) + missed);
    onChanged();
  }); };

  return (
    <>
      <div className="top"><h1>Alerts</h1>{theme}</div>
      <div className="send-wrap">
        <button className="send" onClick={sendNow} disabled={send.busy}>
          <BellFill /><span>{send.busy ? "Sending…" : "Send report"}</span>
        </button>
      </div>
      <p className={`hint ${send.error ? "err" : ""}`} aria-live="polite">{send.error || msg || `Tap to get a report now ${where}.`}</p>

      <div className="list" style={{ marginTop: 40 }}>
        {postpaid
          ? <Item icon={<Gauge />} title="What we tell you" sub={data.due === null ? `Power cuts, ${told}. Bills too, if Kıb-Tek shows an amount` : `New bills, payments, due dates and power cuts, ${told}`} />
          : <Limit limit={d.limit} where={told} onSaved={onChanged} />}
        {tg.state && <Telegram tg={tg} reportsOffered={!postpaid && !data.user.owner} onChanged={onChanged} />}
        <Notifications push={push} where={where} />
        <Item icon={<Clock />} title="Last alert" sub={postpaid ? "Bill or meter change" : "Low balance"} right={fmtWhen(postpaid ? st.lastAlertAt : st.lastLowAlertAt, d.tz)} />
        <Item icon={<Clock />} title="Last report" sub={telegram && !postpaid && (data.user.owner || tg.reports) ? "Daily at 9 AM, or sent from here" : "Sent from here"} right={fmtWhen(st.lastSent?.at, d.tz)} />
      </div>

      <h2>Account</h2>
      <div className="list">
        <Item icon={<Meter />} title="Electricity number" sub={`${data.account}, ${postpaid ? "postpaid" : "prepaid"}`} right={<button className="link" onClick={onChangeMeter}>Change</button>} />
        <Item icon={<Person />} title="Signed in" sub={data.user.email} right={<button className="link" onClick={onSignOut}>Sign out</button>} />
        {onReport && <Item icon={<Bubble />} title="Help improve VoltWise" sub="Report a bug or request a feature" right={<button className="link" onClick={onReport}>Write</button>} />}
        {onDelete && <Item icon={<Bin />} title="Delete account" sub="Removes your account and its history for good" right={<button className="link" onClick={onDelete}>Delete</button>} />}
      </div>

      {data.user.owner && data.user.inviteOnly && <Guests />}
    </>
  );
}

const PUSH_TEXT = {
  on: () => "On",
  off: (where) => `Get alerts here too, as well as ${where}`,
  error: () => "Couldn't check. Reload the page to try again",
  blocked: () => "Blocked. On a computer, click the icon to the left of the web address and allow notifications. On a phone, allow them in its settings. Then open VoltWise again",
  update: () => "Your iPhone or iPad needs iOS 16.4 or later for this",
  unsupported: () => "This browser can't show notifications. Try Chrome, Edge or Firefox",
  install: () => "On iPhone and iPad, VoltWise has to be on your Home Screen first",
};

// Per device: each phone or computer is turned on and off by itself.
function Notifications({ push, where }) {
  const { busy, error, run } = useAction();
  const { state, amounts, quiet } = push;
  if (!state) return null;
  return (
    <div className="push">
      <Item icon={<Phone />} title="Notifications on this device" sub={PUSH_TEXT[state](where)}
        right={state === "on" ? <button className="link" disabled={busy} onClick={() => run(push.turnOff)}>Turn off</button>
          : state === "off" ? <button className="link" disabled={busy} onClick={() => run(push.turnOn)}>{busy ? (quiet ? "Waiting…" : "Turning on…") : "Turn on"}</button> : null} />
      {quiet && <p className="form-err" role="status">Your browser is waiting for your answer. If you don't see a question, click the bell in the address bar and choose <b>Allow</b>. No bell? Click the icon to the left of the web address and allow notifications there.</p>}
      {state === "on" && <label className="check"><input type="checkbox" checked={amounts} disabled={busy} onChange={(e) => { const on = e.target.checked; run(() => push.showAmounts(on)); }} /><span>Show amounts in TL. Anyone who sees your locked screen could read them.</span></label>}
      {state === "install" && (
        <ol className="steps">
          <li>In Safari, tap the Share button. On newer iPhones it's behind the ••• button.</li>
          <li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
          <li>Open VoltWise from your Home Screen and sign in with the 6-digit code from the email.</li>
          <li>Come back to Alerts and tap <b>Turn on</b>.</li>
        </ol>
      )}
      {error && <p className="form-err" role="alert">{error}</p>}
    </div>
  );
}

function Limit({ limit, where, onSaved }) {
  const [value, setValue] = useState(null); // null = not editing
  const { busy, error, setError, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { await api("PUT", "limit", { limit: Number(value.replace(",", ".")) }); await onSaved(); setValue(null); }); };
  if (value === null) {
    return <Item icon={<Gauge />} title="Warning level" sub={`We tell you ${where} when the balance gets this low`}
      right={<><span className="strong">{limit === null ? "–" : `${limit} TL`}</span><button className="link" onClick={() => setValue(String(limit ?? ""))}>Change</button></>} />;
  }
  return (
    <form className="item-form" onSubmit={save}>
      <label htmlFor="limit">Warning level in TL</label>
      <div className="inline"><input id="limit" className="field" inputMode="decimal" autoFocus value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.,]/g, ""))} />
        <button className="primary" disabled={busy || !/^\d+([.,]\d+)?$/.test(value)}>Save</button></div>
      {error && <p className="form-err" role="alert">{error}</p>}
      <button type="button" className="link" onClick={() => { setValue(null); setError(null); }}>Cancel</button>
    </form>
  );
}

// Owner only: who may sign in.
function Guests() {
  const [list, setList] = useState(null);
  const [email, setEmail] = useState("");
  const [asking, setAsking] = useState(null); // the address about to be removed
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setList((await api("GET", "members")).members)); }, []);
  const add = (e) => { e.preventDefault(); run(async () => { setList((await api("PUT", "members", { email })).members); setEmail(""); }); };
  const remove = (who) => run(async () => { setList((await api("DELETE", "members", { email: who })).members); setAsking(null); });
  return (
    <>
      <h2>People</h2>
      <p className="lead">Only the people you add here can sign in. Each one follows their own meter, and you can't see each other's.</p>
      <form className="item-form" onSubmit={add}>
        <label htmlFor="guest">Add someone by email</label>
        <div className="inline"><input id="guest" className="field" type="email" autoCapitalize="none" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value.trim())} />
          <button className="primary" disabled={busy || !email}>Add</button></div>
        {error && <p className="form-err" role="alert">{error}</p>}
      </form>
      <div className="list">
        {(list || []).map((m) => (
          <div className="item" key={m.email}>
            <div className="grow"><div className="t wrap">{m.email}</div><div className="sub">{asking === m.email ? "They'll be signed out and their meter stops being read." : m.joined ? "Has signed in" : "Hasn't signed in yet. Tell them to open VoltWise and enter this email."}</div></div>
            <div className="right">{asking === m.email
              ? <><button className="link danger" disabled={busy} onClick={() => remove(m.email)}>Remove</button><button className="link" onClick={() => setAsking(null)}>Keep</button></>
              : <button className="link" onClick={() => setAsking(m.email)}>Remove</button>}</div>
          </div>
        ))}
      </div>
    </>
  );
}

const S = (p) => <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p} />;
const BellFill = () => <svg width="56" height="56" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M12 2a1.5 1.5 0 0 1 1.5 1.5v.7A6 6 0 0 1 18 10c0 5 2.5 7 2.5 7H3.5S6 15 6 10a6 6 0 0 1 4.5-5.8v-.7A1.5 1.5 0 0 1 12 2Zm-2.2 17h4.4a2.2 2.2 0 0 1-4.4 0Z" /></svg>;
const Gauge = () => <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M12 13V7" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="14" r="2" fill="var(--bg)" /></svg>;
const Phone = () => <S><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2" /></S>;
const Clock = () => <S><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></S>;
const Meter = () => <S><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M13 11l-3 4h4l-3 3" /></S>;
const Bubble = () => <S><path d="M21 12a8 8 0 0 1-8 8H4l2-3.5A8 8 0 1 1 21 12Z" /><path d="M9 10h8M9 14h5" /></S>;
const Bin = () => <S><path d="M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6" /></S>;
const Person = () => <S><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></S>;
