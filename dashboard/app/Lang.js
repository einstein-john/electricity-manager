"use client";

import { LANGS, lang, setLang } from "../lib/i18n.js";
import { api } from "./api.js";

// Around the whole app in layout.js, so the language is set before anything inside is drawn.
export default function Lang({ value, children }) {
  setLang(value);
  return children;
}

// The language that isn't in use, by its own name.
export const other = () => (lang() === "tr" ? "en" : "tr");
export const otherName = () => LANGS[other()];

export async function switchLang() {
  await api("PUT", "lang", { lang: other() });
  location.reload();
}
