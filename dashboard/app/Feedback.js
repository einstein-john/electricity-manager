"use client";

// Report a bug or ask for a feature. It becomes a GitHub issue (src/feedback.js in the Worker).
import { useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";
import { useAction } from "./account.js";
import { Tick, change } from "./motion.js";
import { BackTop } from "./parts.js";
import { rich } from "./rich.js";

const kinds = () => ({
  bug: { tab: t("Report a bug"), title: t("What went wrong?"), details: t("What were you doing, and what did you expect?") },
  feature: { tab: t("Request a feature"), title: t("What would you like?"), details: t("How would it help you?") },
});

export default function Feedback({ onClose }) {
  const [kind, setKind] = useState("bug");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [sent, setSent] = useState(null); // {number, url}
  const { busy, error, run } = useAction();
  const send = (e) => { e.preventDefault(); run(async () => { const got = await api("POST", "feedback", { kind, title, details }); await change(() => setSent(got), "sent"); }); };
  const k = kinds()[kind];

  if (sent) {
    return (
      <main className="app gate">
        <div className="pin-logo"><Tick /></div>
        <h1>{t("Thank you")}</h1>
        <p role="status">{kind === "bug" ? t("Your bug report was sent. It's number {n} on our list.", { n: sent.number }) : t("Your request was sent. It's number {n} on our list.", { n: sent.number })}</p>
        <button className="primary" onClick={onClose}>{t("Done")}</button>
        <div className="gate-links"><a className="link" href={sent.url} target="_blank" rel="noreferrer">{t("See it on GitHub")}</a></div>
      </main>
    );
  }
  return (
    <main className="app gate sub-page">
      <BackTop title={t("Help improve VoltWise")} label={t("Back")} onBack={onClose} />
      <form onSubmit={send}>
        {/* First, because Send can be pressed without scrolling. */}
        <p className="fb-note">{rich("<b>Anyone may be able to read this.</b> It goes on a public list on GitHub, without your name or email. Leave out your electricity number, address and other personal details.")}</p>
        <fieldset className="kinds">
          <legend className="sr-only">{t("What is it about?")}</legend>
          {Object.entries(kinds()).map(([id, v]) => (
            <label key={id} className={kind === id ? "on" : ""}><input type="radio" name="kind" checked={kind === id} onChange={() => setKind(id)} />{v.tab}</label>
          ))}
        </fieldset>
        <label htmlFor="fb-title">{k.title}</label>
        <input id="fb-title" className="field" maxLength={100} minLength={3} required autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label htmlFor="fb-details" className="next">{k.details} <span className="opt">{t("(optional)")}</span></label>
        <textarea id="fb-details" className="field area" maxLength={3000} rows={4} value={details} onChange={(e) => setDetails(e.target.value)} />
        {error && <p className="form-err" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="primary quiet" onClick={onClose}>{t("Cancel")}</button>
          <button className="primary" disabled={busy || title.trim().length < 3}>{busy ? t("Sending…") : t("Send")}</button>
        </div>
      </form>
    </main>
  );
}
