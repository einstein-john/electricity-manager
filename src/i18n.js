// The language of messages: alerts, emails, Telegram and notifications. They're written in English
// where they're made, as t("Balance: {amount}", { amount }), and their Turkish is in tr.js. Text with
// no Turkish yet goes out in English, and test/i18n.test.js names it.
// Errors for the app stay plain English here; the dashboard translates them (dashboard/lib/tr.js).
import { TR } from "./tr.js";

export const isLang = (l) => l === "en" || l === "tr";

// One per message, never shared: different people's messages are made at the same time.
export function translator(lang) {
  const tr = lang === "tr";
  const t = (en, vars = {}) => (tr && Object.hasOwn(TR, en) ? TR[en] : en).replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(vars, k) ? vars[k] : all));
  t.locale = tr ? "tr-TR" : "en-GB";
  t.tl = (n) => `${tr ? n.toFixed(2).replace(".", ",") : n.toFixed(2)} TL`;
  return t;
}
