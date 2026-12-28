"use client";

// Report a bug or ask for a feature. It becomes a GitHub issue (src/feedback.js in the Worker).
import { useState } from "react";
import { api } from "./api.js";
import { useAction } from "./account.js";

const KINDS = {
  bug: { tab: "Report a bug", title: "What went wrong?", details: "What were you doing, and what did you expect?" },
  feature: { tab: "Request a feature", title: "What would you like?", details: "How would it help you?" },
};

export default function Feedback({ onClose }) {
  const [kind, setKind] = useState("bug");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [sent, setSent] = useState(null); // {number, url}
  const { busy, error, run } = useAction();
  const send = (e) => { e.preventDefault(); run(async () => setSent(await api("POST", "feedback", { kind, title, details }))); };
  const k = KINDS[kind];

  if (sent) {
    return (
      <main className="app gate">
        <h1>Thank you</h1>
        <p role="status">Your {kind === "bug" ? "bug report" : "request"} was sent. It's number {sent.number} on our list.</p>
        <button className="primary" onClick={onClose}>Done</button>
        <div className="gate-links"><a className="link" href={sent.url} target="_blank" rel="noreferrer">See it on GitHub</a></div>
      </main>
    );
  }
  return (
    <main className="app gate">
      <h1>Help improve VoltWise</h1>
      <form onSubmit={send}>
        <fieldset className="kinds">
          <legend className="sr-only">What is it about?</legend>
          {Object.entries(KINDS).map(([id, v]) => (
            <label key={id} className={kind === id ? "on" : ""}><input type="radio" name="kind" checked={kind === id} onChange={() => setKind(id)} />{v.tab}</label>
          ))}
        </fieldset>
        <label htmlFor="fb-title">{k.title}</label>
        <input id="fb-title" className="field" maxLength={100} minLength={3} required autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label htmlFor="fb-details" className="next">{k.details} <span className="opt">(optional)</span></label>
        <textarea id="fb-details" className="field area" maxLength={3000} rows={6} value={details} onChange={(e) => setDetails(e.target.value)} />
        <p className="fb-note"><b>Anyone may be able to read this.</b> It goes on a public list on GitHub, without your name or email. Leave out your electricity number, address and other personal details.</p>
        {error && <p className="form-err" role="alert">{error}</p>}
        <button className="primary" disabled={busy || title.trim().length < 3}>{busy ? "Sending…" : "Send"}</button>
      </form>
      <div className="gate-links"><button onClick={onClose}>Cancel</button></div>
    </main>
  );
}
