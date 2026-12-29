"use client";

// Alerts from the person's own Telegram bot: pasting its token, finding their chat, turning it off.
import { useEffect, useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";
import { useAction } from "./account.js";
import { Item } from "./parts.js";
import { rich } from "./rich.js";

export default function Telegram({ tg, reportsOffered, onChanged }) {
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false); // about to disconnect
  const { busy, error, setError, run } = useAction();
  const { state, bot } = tg;
  const change = (method, body = {}) => run(async () => { await api(method, "telegram", body); await onChanged(); setAdding(false); setAsking(false); });
  const button = (text, onClick, cls = "") => <button className={`link ${cls}`} disabled={busy} onClick={onClick}>{text}</button>;
  const open = () => { setError(null); setAdding(true); };

  const sub = {
    off: tg.builtin ? t("On, from the bot this VoltWise was set up with") : t("Get alerts from your own Telegram bot instead of by email"),
    waiting: t("One more step: press Start in @{bot}", { bot }),
    on: asking ? t("VoltWise will forget @{bot}. To use it again you'd need its token.", { bot }) : t("On, from @{bot}", { bot }),
    broken: t("@{bot} stopped working, so alerts go by email. Was it blocked, or did its token change?", { bot }),
  }[state];
  const right = adding ? null : {
    off: () => button(tg.builtin ? t("Use my own") : t("Set up"), open),
    waiting: () => null,
    on: () => (asking ? <>{button(t("Disconnect"), () => change("DELETE"), "danger")}{button(t("Keep"), () => setAsking(false))}</> : button(t("Disconnect"), () => setAsking(true))),
    broken: () => <>{button(t("Set up again"), open)}{button(t("Remove"), () => change("DELETE"))}</>,
  }[state]();

  // ph-no-capture: the token and code must never reach any analytics or screen recording.
  return (
    <div className="push ph-no-capture">
      <Item icon={<Plane />} title="Telegram" sub={sub} right={right} />
      {adding && <AddBot busy={busy} onSave={(token) => change("PUT", { token })} onCancel={() => { setAdding(false); setError(null); }} />}
      {!adding && state === "waiting" && <PressStart tg={tg} busy={busy} run={run} onChanged={onChanged} onCancel={() => change("DELETE")} />}
      {state === "on" && !adding && reportsOffered && <label className="check"><input type="checkbox" checked={tg.reports} disabled={busy} onChange={(e) => change("POST", { reports: e.target.checked })} /><span>{t("Also send me a daily report at 9 AM, without a sound.")}</span></label>}
      {error && <p className="form-err" role="alert">{error}</p>}
    </div>
  );
}

function AddBot({ busy, onSave, onCancel }) {
  const [token, setToken] = useState("");
  return (
    <form className="tg" onSubmit={(e) => { e.preventDefault(); onSave(token); }}>
      <ol className="steps">
        <li>{rich("In Telegram, open <a>@BotFather</a> and send <b>/newbot</b>.", {}, { a: (s) => <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">{s}</a> })}</li>
        <li>{rich("Choose a name for your bot, then a username that ends in <b>bot</b>.")}</li>
        <li>{t("BotFather answers with a token. Copy it and paste it here.")}</li>
      </ol>
      <label htmlFor="tg-token">{t("Bot token")}</label>
      <div className="inline"><input id="tg-token" className="field" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="123456789:ABC…" value={token} onChange={(e) => setToken(e.target.value)} />
        <button className="primary" disabled={busy || !token.trim()}>{busy ? t("Checking…") : t("Next")}</button></div>
      <p className="fb-note">{t("The token lets VoltWise send messages as your bot. It's stored encrypted and never shown again.")}</p>
      <button type="button" className="link" onClick={onCancel}>{t("Cancel")}</button>
    </form>
  );
}

function PressStart({ tg, busy, run, onChanged, onCancel }) {
  const check = async () => { await api("POST", "telegram", {}); await onChanged(); };
  // Coming back from Telegram checks by itself. Quietly: they may not have pressed Start yet.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") run(() => check().catch((e) => { if (e.status !== 409) throw e; })); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  });
  return (
    <div className="tg">
      <a className="primary" href={`https://t.me/${tg.bot}?start=${tg.code}`} target="_blank" rel="noreferrer">{t("Open @{bot}", { bot: tg.bot })}</a>
      <p className="fb-note">{rich("Press <b>Start</b> there and come back. Telegram on another device? Send <code>{code}</code> to @{bot} instead.", tg, { code: (s) => <b className="tg-code">{s}</b> })}</p>
      <div className="gate-links">
        <button disabled={busy} onClick={() => run(check)}>{busy ? t("Checking…") : t("I've done it")}</button>
        <button disabled={busy} onClick={onCancel}>{t("Cancel")}</button>
      </div>
    </div>
  );
}

const Plane = () => <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 3 2 10.5l6.5 2.5L11 20l3.5-4.5L19 19Z" /><path d="M22 3 8.5 13" /></svg>;
