"use client";

// Instead of the app when a hosting limit is reached and there's nothing to show. When Vercel has
// paused the app this file can't load either: public/sw.js then shows the same "paused" screen.
import { lang, t } from "../lib/i18n.js";
import { backAt } from "../lib/limits.js";
import { Logo } from "./account.js";

export default function Limit({ kind, busy, onRetry }) {
  const day = kind === "day";
  return (
    <main className="app gate">
      <Logo />
      <h1>{day ? t("Back at {time}", { time: backAt() }) : t("VoltWise is paused")}</h1>
      <p>{day ? t("VoltWise has reached its limit for today. It starts again by itself.") : t("It has probably used up its hosting allowance, so the app can't open. We don't know yet when it will be back.")}</p>
      <p>{day ? t("Your readings are safe. Your meter may not be checked until then, so an alert could come late.") : t("Your readings are safe. Your meter should still be checked, and your alerts should still arrive.")}</p>
      <button className="primary" onClick={onRetry} disabled={busy}>{busy ? t("Trying…") : t("Try again")}</button>
      <div className="gate-links"><a className="link" href={`https://online.kibtek.com/?lang=${lang()}`} target="_blank" rel="noopener">{t("Open Kıb-Tek's site")}</a></div>
    </main>
  );
}
