// Languages. Text is written in English where it's used, as t("Left on the meter"), and its Turkish
// is looked up in tr.js. Text with no Turkish yet shows in English, and i18n.test.js names it.
//   t("You used {amount} TL", { amount: tl(n) })     values go in {braces}
//   rich("Press <b>Start</b> there")                 the same, with tags (app/rich.js)
// Write whole sentences: joined-up pieces can't be put in another order. Call t() while drawing, not
// in a constant at the top of a file, because the language isn't known yet when files load.
import { TR } from "./tr.js";

export const LANGS = { en: "English", tr: "Türkçe" };
export const isLang = (l) => typeof l === "string" && Object.hasOwn(LANGS, l);

// Set before anything is drawn (app/Lang.js). Changing language reloads the page, so in a browser it
// never changes. It must not be relied on in /api routes: the server is shared by everyone.
let current = "en";
export const setLang = (l) => { current = isLang(l) ? l : "en"; };
export const lang = () => current;
export const locale = () => (current === "tr" ? "tr-TR" : "en-GB");

export const template = (en) => (current === "tr" && Object.hasOwn(TR, en) ? TR[en] : en);
export const fill = (s, vars = {}) => s.replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(vars, k) ? vars[k] : all));
export const t = (en, vars) => fill(template(en), vars);

// A number the way the language writes it: 12.50 or 12,50.
export const num = (n) => (current === "tr" ? String(n).replace(".", ",") : String(n));

// The language to start with: the one chosen before, or else the first of the browser's own
// languages that we have.
export function pickLang(chosen, acceptLanguage) {
  if (isLang(chosen)) return chosen;
  return (acceptLanguage || "").split(",").map((l) => l.trim().slice(0, 2).toLowerCase()).find(isLang) || "en";
}
