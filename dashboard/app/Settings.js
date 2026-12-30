"use client";

// Settings tab: notifications, reports and the account.
import { useEffect, useRef, useState } from "react";
import { fmtWhen } from "../lib/derive.js";
import { LANGS, lang, num, t } from "../lib/i18n.js";
import { api } from "./api.js";
import { useAction } from "./account.js";
import { Placeholder, Tick, useFlash } from "./motion.js";
import Telegram from "./Telegram.js";
import { Meters, meterName } from "./meters.js";
import { other, otherName, switchLang } from "./Lang.js";
import { Item, Switch, tl } from "./parts.js";
import { rich } from "./rich.js";

// The pages Settings opens while `pages` (a PostHog flag, see analytics.js) is on. Without it everything
// is on one page. When the flag is on for everyone, drop OnePage, `pages` and the flag.
export const PAGES = ["notifications", "reports", "account"];

export default function Settings({ pages, page, onOpen, onBack, ...p }) {
  if (!pages) return <OnePage {...p} />;
  if (page === "notifications") return <SubPage title={t("Notifications")} onBack={onBack}><NotificationSettings {...p} /></SubPage>;
  if (page === "reports") return <SubPage title={t("Reports")} onBack={onBack}><ReportSettings {...p} /></SubPage>;
  if (page === "account") return <SubPage title={t("Account")} onBack={onBack}><AccountSettings {...p} /></SubPage>;

  const { telegram, device } = channels(p);
  return (
    <div className="settings">
      <div className="top"><h1>{t("Settings")}</h1>{p.theme}</div>
      <div className="list first">
        <Entry icon={<Bell />} title={t("Notifications")} sub={telegram ? (device ? t("Telegram and this device") : "Telegram") : device ? t("Email and this device") : t("Email")} onClick={() => onOpen("notifications")} />
        <Entry icon={<Page />} title={t("Reports")} sub={p.data.type === "postpaid" ? t("Send one now") : t("Send one now, daily report")} onClick={() => onOpen("reports")} />
        <Entry icon={<Person />} title={t("Account")} sub={t("Email, meters, language")} onClick={() => onOpen("account")} />
      </div>
      {p.onReport && <div className="list more"><Entry icon={<Bubble />} title={t("Help improve VoltWise")} sub={t("Report a bug or request a feature")} onClick={p.onReport} /></div>}
    </div>
  );
}

function OnePage(p) {
  return (
    <div className="settings">
      <div className="top"><h1>{t("Settings")}</h1>{p.theme}</div>
      <h2>{t("Notifications")}</h2>
      <NotificationSettings {...p} />
      <h2>{t("Reports")}</h2>
      <ReportSettings {...p} />
      <h2>{t("Account")}</h2>
      <AccountSettings {...p} help />
    </div>
  );
}

function SubPage({ title, onBack, children }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []); // so a screen reader says where it is
  return (
    <div className="settings sub-page">
      <div className="top"><button className="back" aria-label={t("Back to Settings")} onClick={onBack}><Back /></button><h1 ref={heading} tabIndex={-1}>{title}</h1></div>
      {children}
    </div>
  );
}

const Entry = ({ icon, title, sub, onClick }) => (
  <button className="item entry" onClick={onClick}><span className="ic">{icon}</span>
    <span className="grow"><span className="t">{title}</span><span className="sub">{sub}</span></span><Forward /></button>
);

// Where alerts go: Telegram or else email, and this device as well.
const channels = ({ data, push }) => ({ telegram: data.channels.telegram && data.telegram?.state !== "broken", device: push.state === "on" });
const nameOf = (data) => (data.meters?.length > 1 ? meterName(data) : null); // null when there's only one

function NotificationSettings({ d, data, push, onChanged }) {
  const st = data.status || {};
  const postpaid = data.type === "postpaid";
  const tg = data.telegram || {}; // missing for a moment if the app is updated before the Worker
  const { telegram, device } = channels({ data, push });
  return (
    <>
      <p className="lead">{telegram
        ? device ? t("Alerts come on Telegram and on this device.") : t("Alerts come on Telegram.")
        : device ? t("Alerts come by email and on this device.") : t("Alerts come by email.")}</p>
      <div className="list">
        {postpaid
          ? <Item icon={<Gauge />} title={t("What we tell you")} sub={data.due === null ? t("Power cuts. Bills too, if Kıb-Tek shows an amount") : t("New bills, payments, due dates and power cuts")} />
          : <Limit limit={d.limit} meter={data.meter} name={nameOf(data)} onSaved={onChanged} />}
        <Notifications push={push} postpaid={postpaid} />
        {tg.state && <Telegram tg={tg} onChanged={onChanged} />}
        <Item icon={<Clock />} title={t("Last alert")} sub={postpaid ? t("Bill or meter change") : t("Low balance or few days left")} right={fmtWhen(postpaid ? st.lastAlertAt : st.lastLowAlertAt, d.tz)} />
      </div>
    </>
  );
}

function ReportSettings({ d, data, push, onChanged }) {
  const postpaid = data.type === "postpaid";
  const { telegram } = channels({ data, push });
  return (
    <>
      <SendReport data={data} telegram={telegram} name={nameOf(data)} postpaid={postpaid} onSent={onChanged} />
      <div className="list">
        {!postpaid && data.telegram?.state && <DailyReport tg={data.telegram} owner={data.user.owner} telegram={telegram} onChanged={onChanged} />}
        <Item icon={<Clock />} title={t("Last report")} right={fmtWhen(data.status?.lastSent?.at, d.tz)} />
      </div>
    </>
  );
}

function AccountSettings({ data, help, onChanged, onAddMeter, onSignOut, onDelete, onReport }) {
  const language = useAction();
  return (
    <>
      <div className="list">
        <Item icon={<Person />} title={t("Signed in")} sub={data.user.email} right={<button className="link" onClick={onSignOut}>{t("Sign out")}</button>} />
        <Meters data={data} icon={<Meter />} onChanged={onChanged} onAdd={onAddMeter} />
        <Item icon={<Globe />} title={t("Language")} sub={language.error || t("{language}, also for your alerts and emails", { language: LANGS[lang()] })} right={<button className="link" lang={other()} disabled={language.busy} onClick={() => language.run(switchLang)}>{otherName()}</button>} />
        {help && onReport && <Item icon={<Bubble />} title={t("Help improve VoltWise")} sub={t("Report a bug or request a feature")} right={<button className="link" onClick={onReport}>{t("Write")}</button>} />}
      </div>

      {data.user.owner && data.user.inviteOnly && <Guests />}

      {/* Always last, away from the everyday settings. It opens a page that asks again. */}
      {onDelete && <div className="list delete"><Item icon={<Bin />} title={t("Delete account")} sub={t("Removes your account and its history for good")} right={<button className="link" onClick={onDelete}>{t("Delete")}</button>} /></div>}
    </>
  );
}

function SendReport({ data, telegram, name, postpaid, onSent }) {
  const [msg, setMsg] = useState(null);
  const [sent, flashSent] = useFlash();
  const { busy, error, run } = useAction();
  const send = () => { setMsg(null); run(async () => {
    const j = await api("POST", "send", { meter: data.meter });
    if (!j.sent?.length) throw new Error(t(j.errors?.[0] || "Nothing was sent"));
    const how = j.sent.includes("telegram") ? t("Sent on Telegram.") : t("Sent by email.");
    const balance = postpaid ? "" : ` ${t("Balance {amount} TL.", { amount: tl(j.balance) })}`;
    const missed = telegram && !j.sent.includes("telegram") ? ` ${t("Telegram didn't take it.")}` : "";
    setMsg(how + balance + missed);
    flashSent();
    onSent();
  }); };
  const about = postpaid
    ? name ? t("What you owe and the meter's state for {name}, whenever you ask.", { name }) : t("What you owe and your meter's state, whenever you ask.")
    : name ? t("The balance and recent use for {name}, whenever you ask.", { name }) : t("Your balance and recent use, whenever you ask.");
  return (
    <>
      <p className="lead" aria-live="polite">{msg || about}</p>
      <button className="primary report" onClick={send} disabled={busy}>{busy ? t("Sending…") : sent ? <span className="sent"><Tick size={24} />{t("Sent")}</span> : t("Send a report now")}</button>
      {error && <p className="form-err" role="alert">{error}</p>}
    </>
  );
}

// Comes by Telegram only. The owner always gets it; everyone else chooses, once their own bot is connected.
function DailyReport({ tg, owner, telegram, onChanged }) {
  const { busy, error, run } = useAction();
  const ready = owner ? telegram : tg.state === "on";
  const choose = () => run(async () => { await api("POST", "telegram", { reports: !tg.reports }); await onChanged(); });
  return (
    <div className="push">
      <Item icon={<Calendar />} title={t("Daily report")} sub={ready ? t("On Telegram at 9 AM, without a sound") : t("Comes by Telegram. Set that up first, under Notifications")}
        right={!ready ? null : owner ? t("On") : <Switch label={t("Daily report")} on={tg.reports} disabled={busy} onClick={choose} />} />
      {error && <p className="form-err" role="alert">{error}</p>}
    </div>
  );
}

const PUSH_TEXT = {
  on: (postpaid) => (postpaid ? t("On") : t("You also hear when Kıb-Tek takes money off, from 9 AM")),
  off: () => t("Get alerts here too"),
  error: () => t("Couldn't check. Reload the page to try again"),
  blocked: () => t("Blocked. On a computer, click the icon to the left of the web address and allow notifications. On a phone, allow them in its settings. Then open VoltWise again"),
  update: () => t("Your iPhone or iPad needs iOS 16.4 or later for this"),
  unsupported: () => t("This browser can't show notifications. Try Chrome, Edge or Firefox"),
  install: () => t("On iPhone and iPad, VoltWise has to be on your Home Screen first"),
};

// Per device: each phone or computer is turned on and off by itself.
function Notifications({ push, postpaid }) {
  const { busy, error, run } = useAction();
  const { state, amounts, quiet } = push;
  if (!state) return null;
  const on = state === "on";
  return (
    <>
    <div className="push">
      <Item icon={<Phone />} title={t("This device")} sub={busy && !on ? (quiet ? t("Waiting…") : t("Turning on…")) : PUSH_TEXT[state](postpaid)}
        right={on || state === "off" ? <Switch label={t("Notifications on this device")} on={on} disabled={busy} onClick={() => run(on ? push.turnOff : push.turnOn)} /> : null} />
      {quiet && <p className="form-err" role="status">{rich("Your browser is waiting for your answer. If you don't see a question, click the bell in the address bar and choose <b>Allow</b>. No bell? Click the icon to the left of the web address and allow notifications there.")}</p>}
      {state === "install" && (
        <ol className="steps">
          <li>{t("In Safari, tap the Share button. On newer iPhones it's behind the ••• button.")}</li>
          <li>{rich("Choose <b>Add to Home Screen</b>, then <b>Add</b>.")}</li>
          <li>{t("Open VoltWise from your Home Screen and sign in with the 6-digit code from the email.")}</li>
          <li>{rich("Come back to Settings and turn on <b>This device</b>.")}</li>
        </ol>
      )}
      {error && <p className="form-err" role="alert">{error}</p>}
    </div>
    {on && <Item title={t("Show amounts in TL")} sub={t("Anyone who sees your locked screen could read them")} right={<Switch label={t("Show amounts in TL")} on={amounts} disabled={busy} onClick={() => run(() => push.showAmounts(!amounts))} />} />}
    </>
  );
}

function Limit({ limit, meter, name, onSaved }) {
  const [value, setValue] = useState(null); // null = not editing
  const [saved, flashSaved] = useFlash();
  const { busy, error, setError, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { await api("PUT", "limit", { limit: Number(value.replace(",", ".")), meter }); await onSaved(); setValue(null); flashSaved(); }); };
  if (value === null) {
    return <Item icon={<Gauge />} title={t("Warning level")} sub={name ? t("For {name}, and again when about 3 days and 1 day are left", { name }) : t("And again when about 3 days and 1 day are left")}
      right={<><span className={`strong ${saved ? "slide" : ""}`}>{limit === null ? "–" : `${num(limit)} TL`}</span><button className="link" onClick={() => setValue(limit === null ? "" : num(limit))}>{t("Change")}</button></>} />;
  }
  return (
    <form className="item-form" onSubmit={save}>
      <label htmlFor="limit">{t("Warning level in TL")}</label>
      <div className="inline"><input id="limit" className="field" inputMode="decimal" autoFocus value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.,]/g, ""))} />
        <button className="primary" disabled={busy || !/^\d+([.,]\d+)?$/.test(value)}>{t("Save")}</button></div>
      {error && <p className="form-err" role="alert">{error}</p>}
      <button type="button" className="link" onClick={() => { setValue(null); setError(null); }}>{t("Cancel")}</button>
    </form>
  );
}

// Owner only: who may sign in.
function Guests() {
  const [list, setList] = useState(null);
  const [email, setEmail] = useState("");
  const [added, setAdded] = useState(null); // the address just added, which opens into the list
  const [asking, setAsking] = useState(null); // the address about to be removed
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setList((await api("GET", "members")).members)); }, []);
  const add = (e) => { e.preventDefault(); run(async () => { setList((await api("PUT", "members", { email })).members); setAdded(email.toLowerCase()); setEmail(""); }); };
  const remove = (who) => run(async () => { setList((await api("DELETE", "members", { email: who })).members); setAsking(null); });
  return (
    <>
      <h2>{t("People")}</h2>
      <p className="lead">{t("Only the people you add here can sign in. Each one follows their own meters, and you can't see each other's.")}</p>
      <form className="item-form" onSubmit={add}>
        <label htmlFor="guest">{t("Add someone by email")}</label>
        <div className="inline"><input id="guest" className="field" type="email" autoCapitalize="none" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value.trim())} />
          <button className="primary" disabled={busy || !email}>{t("Add")}</button></div>
        {error && <p className="form-err" role="alert">{error}</p>}
      </form>
      <div className="list">
        {!list && busy && <Placeholder />}
        {(list || []).map((m) => (
          <div className={`item ${m.email === added ? "added" : "arrives"}`} key={m.email}>
            <div className="grow"><div className="t wrap">{m.email}</div><div className="sub">{asking === m.email ? t("They'll be signed out and their meters stop being read.") : m.joined ? t("Has signed in") : t("Hasn't signed in yet. Tell them to open VoltWise and enter this email.")}</div></div>
            <div className="right">{asking === m.email
              ? <><button className="link danger" disabled={busy} onClick={() => remove(m.email)}>{t("Remove")}</button><button className="link" onClick={() => setAsking(null)}>{t("Keep")}</button></>
              : <button className="link" onClick={() => setAsking(m.email)}>{t("Remove")}</button>}</div>
          </div>
        ))}
      </div>
    </>
  );
}

const S = (p) => <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p} />;
const Gauge = () => <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor" /><path d="M12 13V7" stroke="var(--bg)" strokeWidth="2" strokeLinecap="round" /><circle cx="12" cy="14" r="2" fill="var(--bg)" /></svg>;
const Phone = () => <S><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2" /></S>;
const Bell = () => <S><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></S>;
const Page = () => <S><path d="M6 2h8l5 5v15H6z" /><path d="M9 12h7M9 16h7" /></S>;
const Back = () => <S><path d="m15 6-6 6 6 6" /></S>;
const Forward = () => <S width="22" height="22"><path d="m9 6 6 6-6 6" /></S>;
const Calendar = () => <S><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /></S>;
const Clock = () => <S><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></S>;
const Meter = () => <S><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M13 11l-3 4h4l-3 3" /></S>;
const Bubble = () => <S><path d="M21 12a8 8 0 0 1-8 8H4l2-3.5A8 8 0 1 1 21 12Z" /><path d="M9 10h8M9 14h5" /></S>;
const Bin = () => <S><path d="M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6" /></S>;
const Globe = () => <S><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2c3 3 4 6.5 4 10s-1 7-4 10c-3-3-4-6.5-4-10s1-7 4-10Z" /></S>;
const Person = () => <S><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></S>;
