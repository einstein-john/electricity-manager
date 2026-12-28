"use client";

// Signing in and setting the electricity number: the two screens a new person sees first.
import { useState } from "react";
import { api } from "./api.js";

const Logo = () => <div className="pin-logo"><svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg></div>;

// Runs an action with a busy flag and one message under the form.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (fn) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

export function SignIn({ onDone }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(null); // {id, inviteOnly}
  const [code, setCode] = useState("");
  const { busy, error, setError, run } = useAction();

  const ask = (e) => { e?.preventDefault(); run(async () => { setSent(await api("POST", "login", { email })); setCode(""); }); };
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
        <Logo />
        <h1>Check your email</h1>
        <p>{sent.inviteOnly ? <>If <b>{email}</b> has been invited, we've sent it a sign-in link and a code.</> : <>We've sent a sign-in link and a code to <b>{email}</b>.</>} Tap the link, or type the code here.</p>
        <form onSubmit={check}>
          <label htmlFor="code">6-digit code</label>
          <input id="code" className="field code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ""))} />
          {error && <p className="form-err" role="alert">{error}</p>}
          <button className="primary" disabled={busy || code.replace(/\D/g, "").length !== 6}>{busy ? "Checking…" : "Sign in"}</button>
        </form>
        <div className="gate-links">
          <button onClick={ask} disabled={busy}>Send a new email</button>
          <button onClick={() => { setSent(null); setError(null); }}>Use another address</button>
        </div>
      </main>
    );
  }
  return (
    <main className="app gate">
      <Logo />
      <h1>Sign in to VoltWise</h1>
      <p>Enter your email and we'll send you a sign-in link. There's no password.</p>
      <form onSubmit={ask}>
        <label htmlFor="email">Email</label>
        <input id="email" className="field" type="email" autoComplete="email" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value.trim())} />
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !email}>{busy ? "Sending…" : "Email me a link"}</button>
      </form>
    </main>
  );
}

// `current` is set when someone changes an existing number.
export function MeterForm({ current, currentType, onDone, onCancel, onSignOut, onReport }) {
  const [account, setAccount] = useState("");
  const [type, setType] = useState(currentType || "prepaid");
  const [mine, setMine] = useState(false);
  const { busy, error, run } = useAction();
  const save = (e) => { e.preventDefault(); run(async () => { await api("PUT", "meter", { account, type, mine }); await onDone(); }); };
  return (
    <main className="app gate">
      <Logo />
      <h1>{current ? "Change electricity number" : "Add your electricity number"}</h1>
      <p>{current
        ? <>You're following <b>{current}</b>. Its history is kept in case you switch back.</>
        : "It's your Kıb-Tek account number, the one you use to top up or pay your bill."}</p>
      <form onSubmit={save}>
        <fieldset className="choice">
          <legend>How do you pay?</legend>
          <label className="check"><input type="radio" name="type" checked={type === "prepaid"} onChange={() => setType("prepaid")} /><span><b>Prepaid</b><small>You top up first, then use it</small></span></label>
          <label className="check"><input type="radio" name="type" checked={type === "postpaid"} onChange={() => setType("postpaid")} /><span><b>Postpaid</b><small>You get a bill after you use it</small></span></label>
        </fieldset>
        <label htmlFor="account">Electricity number</label>
        <input id="account" className="field" inputMode="numeric" autoComplete="off" maxLength={14} required autoFocus value={account} onChange={(e) => setAccount(e.target.value.replace(/[^\d ]/g, ""))} />
        <label className="check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /><span>This is my meter, or its owner said I can follow it.</span></label>
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !mine || account.replace(/\D/g, "").length < 4}>{busy ? "Checking with Kıb-Tek…" : "Save"}</button>
      </form>
      <div className="gate-links">
        {onCancel && <button onClick={onCancel}>Cancel</button>}
        {onReport && <button onClick={onReport}>Report a problem</button>}
        {onSignOut && <button onClick={onSignOut}>Sign out</button>}
      </div>
    </main>
  );
}
