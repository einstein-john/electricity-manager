"use client";

// Signing in and setting the electricity number: the two screens a new person sees first.
import { useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";
import { CodeForm, WhatNext, heir, managed } from "./Apartment.js";
import { About, Sample } from "./Intro.js";
import { Slow, change, markBusy } from "./motion.js";
import { other, otherName, switchLang } from "./Lang.js";
import { rich } from "./rich.js";

export const Logo = ({ mail }) => (
  <div className={`pin-logo ${mail ? "mail" : ""}`}>
    <svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>
    {mail && <svg className="envelope" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="m3.5 7 8.5 6.5L20.5 7" /></svg>}
  </div>
);

// Runs an action with a busy flag and one message under the form.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (fn) => {
    if (busy) return;
    const free = markBusy(); // the line runs along the button that was pressed
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); free(); }
  };
  return { busy, error, setError, run };
}

export function SignIn({ onDone, deleted, invited }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(null); // {id, inviteOnly}
  const [code, setCode] = useState("");
  const { busy, error, setError, run } = useAction();

  const ask = (e) => { e?.preventDefault(); run(async () => {
    const got = await api("POST", "login", { email });
    const show = () => { setSent(got); setCode(""); };
    if (sent) show(); else await change(show, "step");
  }); };
  const check = (e) => {
    e.preventDefault();
    run(async () => {
      try { await api("POST", "verify", { id: sent.id, code }); } catch (err) { if (err.expired) setCode(""); throw err; }
      await onDone();
    });
  };

  if (sent) {
    return (
      <main className="app gate">
        <Logo mail />
        <h1>{t("Check your email")}</h1>
        <p>{sent.inviteOnly ? rich("If <b>{email}</b> has been invited, we've sent it a sign-in link and a code.", { email }) : rich("We've sent a sign-in link and a code to <b>{email}</b>.", { email })} {t("Tap the link, or type the code here.")}</p>
        <form onSubmit={check}>
          <label htmlFor="code">{t("6-digit code")}</label>
          <input id="code" className="field code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ""))} />
          {error && <p className="form-err" role="alert">{error}</p>}
          <button className="primary" disabled={busy || code.replace(/\D/g, "").length !== 6}>{busy ? t("Checking…") : t("Sign in")}</button>
        </form>
        <div className="gate-links">
          <button onClick={ask} disabled={busy}>{t("Send a new email")}</button>
          <button onClick={() => change(() => { setSent(null); setError(null); }, "back")}>{t("Use another address")}</button>
        </div>
      </main>
    );
  }
  return (
    <main className="app gate welcome">
      <section className="wl-start">
        {deleted && <p className="wl-done" role="status">{t("Your account was deleted.")}</p>}
        {invited && <p className="wl-done" role="status">{t("Sign in to open your invitation.")}</p>}
        <div className="gate-top"><Logo /><button className="link" lang={other()} disabled={busy} onClick={() => run(switchLang)}>{otherName()}</button></div>
        <h1>{t("Know before your electricity runs out")}</h1>
        <p>{t("VoltWise reads your Kıb-Tek meter, shows what you spend each day and warns you in time.")}</p>
        <form onSubmit={ask}>
          <label htmlFor="email">{t("Email")}</label>
          <input id="email" className="field" type="email" autoComplete="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value.trim())} />
          {error && <p className="form-err" role="alert">{error}</p>}
          <button className="primary" disabled={busy || !email}>{busy ? t("Sending…") : t("Email me a link")}</button>
          <p className="fb-note">{t("We'll email you a sign-in link. There's no password, and new accounts start the same way.")}</p>
        </form>
      </section>
      <Sample />
      <About />
    </main>
  );
}

// `another` is set when the person already follows a meter.
export function MeterForm({ code, another, onDone, onCancel, onSignOut, onDelete, onReport, onInvitation }) {
  const [account, setAccount] = useState("");
  const [name, setName] = useState("");
  const [mine, setMine] = useState(false);
  const [typing, setTyping] = useState(Boolean(code)); // an invitation code instead
  const { busy, error, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { const { meter } = await api("PUT", "meter", { account, mine, name }); await onDone(meter); }); };
  if (typing) return <CodeForm onCode={onInvitation} onCancel={() => (code ? onCancel() : setTyping(false))} />;
  return (
    <main className="app gate">
      <Logo />
      <h1>{another ? t("Add another meter") : t("Add your electricity number")}</h1>
      <p>{another
        ? t("You'll get its alerts too, and can switch between your meters at the top of each screen.")
        : t("It's your Kıb-Tek account number, the one you use to top up or pay your bill. Prepaid and postpaid both work.")}</p>
      <form onSubmit={save}>
        <label htmlFor="account">{t("Electricity number")}</label>
        <input id="account" className="field" inputMode="numeric" autoComplete="off" maxLength={14} required autoFocus value={account} onChange={(e) => setAccount(e.target.value.replace(/[^\d ]/g, ""))} />
        {another && <>
          <label className="next" htmlFor="meter-name">{t("Name")} <span className="opt">{t("(optional)")}</span></label>
          <input id="meter-name" className="field" autoComplete="off" maxLength={30} placeholder={t("Mum's flat")} value={name} onChange={(e) => setName(e.target.value)} />
        </>}
        <label className="check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /><span>{t("This is my meter, or its owner said I can follow it.")}</span></label>
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !mine || account.replace(/\D/g, "").length < 4}>{busy ? t("Checking with Kıb-Tek…") : t("Save")}</button>
        <Slow busy={busy}>{t("Kıb-Tek is slow to answer. Still checking…")}</Slow>
      </form>
      <div className="gate-links">
        {onInvitation && <button onClick={() => setTyping(true)}>{t("I have an invitation")}</button>}
        {onCancel && <button onClick={onCancel}>{t("Cancel")}</button>}
        {onReport && <button onClick={onReport}>{t("Report a problem")}</button>}
        {onSignOut && <button onClick={onSignOut}>{t("Sign out")}</button>}
        {onDelete && <button onClick={onDelete}>{t("Delete account")}</button>}
      </div>
    </main>
  );
}

export function DeleteAccount({ user, data, onDelete, onCancel }) {
  const [sure, setSure] = useState(false);
  const shared = managed(data), joined = (data?.meters || []).filter((m) => m.manager === false);
  const [next, setNext] = useState(() => Object.fromEntries(shared.map((m) => [m.id, heir(m)]))); // what happens to each
  const { busy, error, run } = useAction();
  return (
    <main className="app gate">
      <h1>{t("Delete your account?")}</h1>
      <p>{shared.length || joined.length
        ? rich("This deletes the account for <b>{email}</b>: the meters you don't share, their history and your alert settings. It can't be undone.", { email: user?.email })
        : rich("This deletes the account for <b>{email}</b>: your electricity numbers, their history and your alert settings. It can't be undone.", { email: user?.email })}</p>
      <p>{t("You'll be signed out on every device and alerts will stop. Bug reports and requests you sent stay on GitHub, without your name or email.")}</p>
      {user?.inviteOnly && <p>{t("To come back you'd need a new invitation.")}</p>}
      {joined.map((m) => <p key={m.id}>{t("You'll also leave {name}. The others there keep its history.", { name: m.name || m.account })}</p>)}
      {shared.map((m) => <WhatNext key={m.id} m={m} value={next[m.id]} onChange={(v) => setNext({ ...next, [m.id]: v })} end={t("Delete it for everyone")} />)}
      <label className="check"><input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} /><span>{shared.length ? t("I understand that I can't undo this.") : t("I understand that my account and its history will be gone for good.")}</span></label>
      {error && <p className="form-err" role="alert">{error}</p>}
      <button className="primary danger" disabled={busy || !sure} onClick={() => run(() => onDelete(next))}>{busy ? t("Deleting…") : t("Delete my account")}</button>
      <div className="gate-links"><button disabled={busy} onClick={onCancel}>{t("Keep my account")}</button></div>
    </main>
  );
}
