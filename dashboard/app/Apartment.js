"use client";

// Sharing a meter with the people someone lives with: the Apartment page under Settings, the page an
// invitation opens, and the questions for a manager who goes. The Worker checks every rule again.
import { useEffect, useState } from "react";
import { locale, t } from "../lib/i18n.js";
import { api } from "./api.js";
import { Logo, useAction } from "./account.js";
import { Tick, useFlash } from "./motion.js";
import { BackTop, Item } from "./parts.js";
import { rich } from "./rich.js";

const DAYS = 3; // how long an invitation works; the Worker decides

// An invitation this browser opened, until it's answered.
export const invitation = {
  get: () => { try { const i = JSON.parse(localStorage.invitation); return Date.now() - i.at < DAYS * 24 * 3600e3 ? i.code : null; } catch { return null; } },
  set: (code) => { try { if (code) localStorage.invitation = JSON.stringify({ code, at: Date.now() }); else localStorage.removeItem("invitation"); } catch {} },
};

const listed = (names, type = "conjunction") => new Intl.ListFormat(locale(), { type }).format(names);
const label = (m) => m.name || m.account;
const others = (m) => (m.people || []).filter((p) => !p.you);
const day = (at, tz, weekday) => new Intl.DateTimeFormat(locale(), { timeZone: tz, day: "numeric", month: "long", ...(weekday ? { weekday: "long" } : {}) }).format(at);
export const currentMeter = (data) => data.meters?.find((m) => m.id === data.meter);
export const sharedWith = (m) => (m?.shared ? t("Shared with {names}", { names: listed(others(m).map((p) => p.name)) }) : t("Share with the people you live with"));

// Above the history: who else sees it.
export function SharedLine({ meter, onOpen }) {
  if (!meter?.shared) return null;
  return <button className="ap-line" onClick={onOpen}><House size={22} /><span>{t("{name}, shared with {names}", { name: label(meter), names: listed(others(meter).map((p) => p.name)) })}</span></button>;
}

export default function Apartment({ data, tz, onBack, onChanged, onLeft }) {
  const m = currentMeter(data);
  const [made, setMade] = useState(null); // the invitation just made: {code, until}. It can't be shown again later.
  useEffect(() => { onChanged(); }, []); // someone may have joined or left since the app opened
  // It's a step in the browser's history, so Back returns to the list.
  useEffect(() => {
    const close = () => setMade(null);
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, []);
  const invite = async (more) => {
    const got = await api("POST", "invites", { meter: m.id, ...more });
    await onChanged();
    history.pushState({ invitation: true }, "");
    setMade(got);
    window.scrollTo(0, 0);
  };
  if (made) return <Page key="made" title={t("Invite someone")} label={t("Back to Apartment")} onBack={() => history.back()}><Invitation {...made} name={label(m)} tz={tz} /></Page>;
  return (
    <Page key="list" title={t("Apartment")} label={t("Back to Settings")} onBack={onBack}>
      {m.people.length ? <People m={m} data={data} tz={tz} onInvite={invite} onChanged={onChanged} onLeft={onLeft} /> : <FirstTime m={m} max={data.maxPeople} onInvite={invite} />}
    </Page>
  );
}

const Page = ({ title, label: back, onBack, children }) => <div className="settings sub-page apartment"><BackTop title={title} label={back} onBack={onBack} />{children}</div>;

function FirstTime({ m, max, onInvite }) {
  const [name, setName] = useState("");
  const [apartment, setApartment] = useState("");
  const { busy, error, run } = useAction();
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(() => onInvite({ name, apartment })); }}>
      <p className="lead">{rich("Share <b>{name}</b> with up to {n} people you live with.", { name: label(m), n: max - 1 })}</p>
      <Fact icon={<Chart />}>{t("They see the electricity number, the balance and the whole history.")}</Fact>
      <Fact icon={<Bell />}>{t("Everyone gets the alerts, by email, on their phone or on Telegram.")}</Fact>
      <Fact icon={<Key />}>{t("Anyone here can invite others. As the manager, only you can remove people and change the warning level.")}</Fact>
      {!m.name && <NameField id="ap-home" label={t("What should the apartment be called?")} placeholder={t("Home")} value={apartment} onChange={setApartment} />}
      <NameField id="ap-name" label={t("Your name, as the others will see it")} value={name} onChange={setName} person />
      {error && <p className="form-err" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !name.trim() || !(m.name || apartment.trim())}>{t("Create an invitation")}</button>
    </form>
  );
}

const NameField = ({ id, label: text, value, onChange, placeholder, person }) => (
  <div className="ap-field"><label htmlFor={id}>{text}</label>
    <input id={id} className="field" autoComplete={person ? "given-name" : "off"} maxLength={30} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} /></div>
);

function Invitation({ code, until, name, tz }) {
  const link = `${location.origin}/join#${code}`;
  const [copied, flash] = useFlash();
  const { error, run } = useAction();
  const toClipboard = async () => {
    try { await navigator.clipboard.writeText(link); } catch { throw new Error(t("This browser couldn't copy it. Select the link above and copy it.")); }
    flash();
  };
  const share = () => run(async () => {
    try { await navigator.share({ text: t("Follow the electricity of {name} with me on VoltWise:", { name }), url: link }); } catch (e) { if (e.name !== "AbortError") await toClipboard(); }
  });
  const canShare = Boolean(navigator.share);
  const done = <span className="sent"><Tick size={24} />{t("Copied")}</span>;
  return (
    <>
      <p className="lead">{t("Send this link to one person. It works once, until {day}.", { day: day(until, tz, true) })}</p>
      <div className="ap-link">{link}</div>
      {canShare && <button className="primary" onClick={share}>{t("Share the link")}</button>}
      <button className={`primary ${canShare ? "quiet" : ""}`} onClick={() => run(toClipboard)}>{copied ? done : t("Copy the link")}</button>
      {error && <p className="form-err" role="alert">{error}</p>}
      <h2>{t("Or give them the code")}</h2>
      <p className="ap-code">{code.slice(0, 4)} {code.slice(4)}</p>
      <p className="lead">{rich("When VoltWise asks them for an electricity number, they tap <b>I have an invitation</b> and type it.")}</p>
      <p className="ap-small">{t("The first person to use it can join. We'll tell everyone in {name} when they do.", { name })}</p>
    </>
  );
}

function People({ m, data, tz, onInvite, onChanged, onLeft }) {
  const [asking, setAsking] = useState(null); // whose removal is being asked about, or "leave"
  const [handing, setHanding] = useState(false);
  const { busy, error, run } = useAction();
  const name = label(m), rest = others(m), boss = m.people.find((p) => p.manager)?.name, invites = data.invites || [];
  const remove = (p) => run(async () => { await api("DELETE", "people", { meter: m.id, person: p.id }); await onChanged(); setAsking(null); });
  const cancel = (i) => run(async () => { try { await api("DELETE", "invites", { meter: m.id, invite: i.id }); } finally { await onChanged(); } });
  const leave = () => run(async () => { await api("DELETE", "meter", { meter: m.id }); await onLeft(); });
  return (
    <>
      <p className="lead">{!m.manager ? rich("<b>{person}</b> manages {name}. Only {person} can remove people or change the warning level.", { person: boss, name })
        : rest.length ? rich("{n} people share <b>{name}</b>. All of them get its alerts.", { n: m.people.length, name }) : rich("Nobody has joined <b>{name}</b> yet.", { name })}</p>
      <div className="list">
        {m.people.map((p) => (
          <Person key={p.id} mark={[...p.name][0].toLocaleUpperCase(locale())} title={p.name}
            sub={asking === p.id ? t("{person} stops seeing {name} and getting its alerts at once. The history stays.", { person: p.name, name }) : p.you ? (p.manager ? t("You, the manager") : t("You")) : p.manager ? t("Manager") : p.email}
            right={!m.manager || p.you ? null : asking === p.id
              ? <><button className="link danger" disabled={busy} onClick={() => remove(p)}>{t("Remove")}</button><button className="link" onClick={() => setAsking(null)}>{t("Keep")}</button></>
              : <button className="link" aria-label={t("Remove {name}", { name: p.name })} onClick={() => setAsking(p.id)}>{t("Remove")}</button>} />
        ))}
        {invites.map((i) => (
          <Person key={i.id} mark={<Plus />} empty title={t("Invitation sent")} sub={`${t("Works until {day}", { day: day(i.until, tz) })}${rest.length && i.by ? `, ${t("from {name}", { name: i.by })}` : ""}`}
            right={i.canCancel && <button className="link" disabled={busy} onClick={() => cancel(i)}>{t("Cancel")}</button>} />
        ))}
      </div>
      {error && <p className="form-err" role="alert">{error}</p>}
      {m.people.length + invites.length < data.maxPeople
        ? <button className="primary" disabled={busy} onClick={() => run(() => onInvite({}))}>{t("Invite someone")}</button>
        : <p className="lead">{t("Up to {n} people can share an apartment, invitations included.", { n: data.maxPeople })}</p>}
      {m.manager && rest.length > 0 && <div className="list more">
        {handing ? <HandOver m={m} rest={rest} onChanged={onChanged} onClose={() => setHanding(false)} />
          : <Item icon={<Key />} title={t("Change the manager")} sub={t("Hand {name} over to {names}", { name, names: listed(rest.map((p) => p.name), "disjunction") })} right={<button className="link" onClick={() => setHanding(true)}>{t("Choose")}</button>} />}
      </div>}
      {!m.manager && <div className="list delete">
        <Item icon={<Door />} title={t("Leave {name}", { name })} sub={asking === "leave" ? t("To come back you'd need a new invitation.") : t("You lose its history and alerts. The others keep theirs")}
          right={asking === "leave"
            ? <><button className="link danger" disabled={busy} onClick={leave}>{t("Leave")}</button><button className="link stay" onClick={() => setAsking(null)}>{t("Stay")}</button></>
            : <button className="link" onClick={() => setAsking("leave")}>{t("Leave")}</button>} />
      </div>}
    </>
  );
}

const Person = ({ mark, empty, title, sub, right }) => (
  <div className="item"><span className={`av ${empty ? "empty" : ""}`} aria-hidden="true">{mark}</span>
    <div className="grow"><div className="t wrap">{title}</div>{sub && <div className="sub">{sub}</div>}</div><div className="right">{right}</div></div>
);

function HandOver({ m, rest, onChanged, onClose }) {
  const [to, setTo] = useState(rest[0].id);
  const { busy, error, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { await api("PUT", "manager", { meter: m.id, person: to }); await onChanged(); onClose(); window.scrollTo(0, 0); }); };
  return (
    <form className="item-form" onSubmit={save}>
      <fieldset className="ap-options"><legend>{t("Who should manage {name}?", { name: label(m) })}</legend>
        {rest.map((p) => <Option key={p.id} group="manager" title={p.name} sub={p.email} on={to === p.id} onChange={() => setTo(p.id)} />)}
      </fieldset>
      <p className="ap-small">{t("You stay in the apartment, but you can't remove people or change the warning level any more.")}</p>
      {error && <p className="form-err" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{t("Change the manager")}</button>
      <button type="button" className="link" onClick={onClose}>{t("Cancel")}</button>
    </form>
  );
}

const Option = ({ group, title, sub, on, onChange }) => (
  <label className={`ap-option ${on ? "on" : ""}`}><input type="radio" name={group} checked={on} onChange={onChange} /><span><span className="t">{title}</span>{sub && <span className="sub">{sub}</span>}</span></label>
);

// What happens to an apartment when its manager goes: `value` is who takes it over, or "end".
export const heir = (m) => others(m)[0]?.id;
export const managed = (data) => (data?.meters || []).filter((m) => m.manager && m.shared);
export function WhatNext({ m, value, onChange, end }) {
  const rest = others(m), first = rest[0].name;
  return (
    <fieldset className="ap-options"><legend>{t("You share {name}. What should happen to it?", { name: label(m) })}</legend>
      <Option group={`next-${m.id}`} title={t("Leave it to {person}", { person: first })} on={value === rest[0].id} onChange={() => onChange(rest[0].id)}
        sub={rest.length > 1 ? t("{person} becomes the manager. {names} keep the history and alerts", { person: first, names: listed(rest.map((p) => p.name)) }) : t("{person} becomes the manager and keeps the history and alerts", { person: first })} />
      <Option group={`next-${m.id}`} title={end} on={value === "end"} onChange={() => onChange("end")}
        sub={rest.length > 1 ? t("{names} lose the history and alerts too", { names: listed(rest.map((p) => p.name)) }) : t("{person} loses the history and alerts too", { person: first })} />
    </fieldset>
  );
}

// The page an invitation opens.
export function Join({ code, email, onJoined, onClose }) {
  const [it, setIt] = useState(null);
  const [name, setName] = useState("");
  const [dead, setDead] = useState(null); // why the invitation can't be used any more
  const { busy, error, run } = useAction();
  const ask = (method, body) => api(method, "join", { code, ...body }).catch((e) => { if (e.expired) setDead(e.message); throw e; });
  const look = () => run(async () => setIt(await ask("POST")));
  useEffect(() => { look(); }, [code]);
  const [joined, setJoined] = useState(null); // the meter's id. If it couldn't be loaded, trying again only loads it: the code is used up
  const join = (e) => { e.preventDefault(); run(async () => {
    const id = joined ?? (await ask("PUT", { name })).meter;
    setJoined(id);
    await onJoined(id);
  }); };
  if (!it || dead) {
    return (
      <main className="app gate">
        <Logo />
        <h1>{dead ? t("This invitation doesn't work") : t("Opening your invitation…")}</h1>
        {(dead || error) && <p role="alert">{dead || error}</p>}
        {error && !dead && <button className="primary" disabled={busy} onClick={look}>{t("Try again")}</button>}
        {(dead || error) && <button className={`primary ${dead ? "" : "quiet"}`} onClick={onClose}>{t("Go to VoltWise")}</button>}
      </main>
    );
  }
  if (it.already) {
    return <main className="app gate"><Logo /><h1>{t("You're already in {name}", { name: it.name })}</h1><button className="primary" disabled={busy} onClick={() => run(() => onJoined(it.meter))}>{t("Open it")}</button></main>;
  }
  return (
    <main className="app gate apartment">
      <Logo />
      <h1>{t("Join {name}?", { name: it.name })}</h1>
      <p>{rich("<b>{person}</b> invited you to share this apartment's electricity.", { person: it.from ?? it.manager })}</p>
      <div className="ap-facts">
        <Fact icon={<Chart />}>{t("You'll see its balance and the whole history.")}</Fact>
        <Fact icon={<Bell />}>{t("You'll get its alerts, like everyone else there.")}</Fact>
        <Fact icon={<Eye />}>{t("The others see your name. {manager} also sees your email. Your other meters stay private.", { manager: it.manager })}</Fact>
        {it.own && <Fact icon={<House />}>{t("You already follow this meter by yourself. Yours is put aside while you're here, and comes back if you leave.")}</Fact>}
      </div>
      <form onSubmit={join}>
        <NameField id="join-name" label={t("Your name")} value={name} onChange={setName} person />
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !name.trim()}>{busy ? t("Joining…") : joined ? t("Try again") : t("Join")}</button>
      </form>
      <div className="gate-links ap-foot"><button onClick={onClose}>{t("Not now")}</button><span>{email}</span></div>
    </main>
  );
}

// For someone who was given the code instead of the link.
export function CodeForm({ onCode, onCancel }) {
  const [code, setCode] = useState("");
  return (
    <main className="app gate">
      <Logo />
      <h1>{t("Enter your invitation code")}</h1>
      <p>{t("It has 8 letters and numbers. Someone in the apartment can make one in Settings, under Apartment.")}</p>
      <form onSubmit={(e) => { e.preventDefault(); onCode(code); }}>
        <label htmlFor="invitation">{t("Invitation code")}</label>
        <input id="invitation" className="field code" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9 ]/g, ""))} />
        <button className="primary" disabled={code.replace(/ /g, "").length !== 8}>{t("Next")}</button>
      </form>
      <div className="gate-links"><button onClick={onCancel}>{t("Cancel")}</button></div>
    </main>
  );
}

const Fact = ({ icon, children }) => <div className="ap-fact"><span className="ic">{icon}</span><span className="grow">{children}</span></div>;
const S = ({ size = 26, children }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
export const House = (p) => <S {...p}><path d="M3 11 12 3l9 8M5 9.5V21h14V9.5M10 21v-6h4v6" /></S>;
const Chart = () => <S><path d="M5 20v-8M12 20V5M19 20v-11" /></S>;
const Bell = () => <S><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></S>;
const Key = () => <S><circle cx="8" cy="15" r="5" /><path d="m11.5 11.5 9-9M16 7l3 3" /></S>;
const Door = () => <S><path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" /></S>;
const Eye = () => <S><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></S>;
const Plus = () => <S size={20}><path d="M12 5v14M5 12h14" /></S>;
