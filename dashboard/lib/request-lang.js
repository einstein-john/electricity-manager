// The language of the visitor a page or /api route is answering. Server only.
import { cookies, headers } from "next/headers";
import { isLang, pickLang } from "./i18n.js";

const COOKIE = "lang";

// Null until they, or the account they signed in to, have chosen one.
export async function chosenLang() {
  const l = (await cookies()).get(COOKIE)?.value;
  return isLang(l) ? l : null;
}
export const requestLang = async () => pickLang(await chosenLang(), (await headers()).get("accept-language"));
// Set by the server, because Safari forgets cookies set by a page after a week.
export const rememberLang = async (l) => (await cookies()).set(COOKIE, l, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 365 * 24 * 3600 });
