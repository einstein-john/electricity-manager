"use client";

// Signing in and setting the electricity number: the two screens a new person sees first.
import { useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";
import { Slow, change, markBusy } from "./motion.js";
import { other, otherName, switchLang } from "./Lang.js";
import { rich } from "./rich.js";

const Logo = ({ mail }) => (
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

export function SignIn({ onDone }) {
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
    <main className="app gate">
      <div className="gate-top"><Logo /><button className="link" lang={other()} disabled={busy} onClick={() => run(switchLang)}>{otherName()}</button></div>
      <h1>{t("Sign in to VoltWise")}</h1>
      <p>{t("Enter your email and we'll send you a sign-in link. There's no password.")}</p>
      <form onSubmit={ask}>
        <label htmlFor="email">{t("Email")}</label>
        <input id="email" className="field" type="email" autoComplete="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value.trim())} />
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !email}>{busy ? t("Sending…") : t("Email me a link")}</button>
      </form>
    </main>
  );
}

// `another` is set when the person already follows a meter.
export function MeterForm({ another, onDone, onCancel, onSignOut, onReport }) {
  const [account, setAccount] = useState("");
  const [name, setName] = useState("");
  const [mine, setMine] = useState(false);
  const { busy, error, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { const { meter } = await api("PUT", "meter", { account, mine, name }); await onDone(meter); }); };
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
        {onCancel && <button onClick={onCancel}>{t("Cancel")}</button>}
        {onReport && <button onClick={onReport}>{t("Report a problem")}</button>}
        {onSignOut && <button onClick={onSignOut}>{t("Sign out")}</button>}
      </div>
    </main>
  );
}
