// When the free plans this app runs on are used up.
//   "day"     Cloudflare: the Worker or its database reached the day's limit. Starts again at midnight UTC.
//   "hosting" Vercel: the whole app is paused, and only its owner can start it again.
import { locale, t } from "./i18n.js";

// Cloudflare answers 1027 itself, without running the Worker, when the day's requests are used up.
// The Worker's own answer, for the database, already says { limit: "day" }.
export function isWorkerLimit(status, text) {
  if (status < 400) return false;
  try { return JSON.parse(text).error_code === 1027; } catch { return /\berror(?: code)?:?\s*1027\b/i.test(text); }
}

// What stopped this answer from one of the app's own /api routes, or null. public/sw.js looks for the same header.
export function limitOf(res, body) {
  if (body?.limit === "day") return "day";
  return /^DEPLOYMENT_(DISABLED|PAUSED)$/.test(res.headers.get("x-vercel-error")) || res.status === 402 ? "hosting" : null;
}

// Midnight UTC, as the time on this person's own clock.
export function backAt(now = Date.now(), timeZone) {
  const DAY = 24 * 3600e3;
  return new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", timeZone }).format((Math.floor(now / DAY) + 1) * DAY);
}

// One line, for under a form.
export const limitText = (kind) => (kind === "day"
  ? t("VoltWise has reached today's limit. It works again at {time}.", { time: backAt() })
  : t("VoltWise is paused, probably because it has used up its hosting allowance. Try again later."));
