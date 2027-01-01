const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

// Six digits, without modulo bias.
export function randomCode() {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= 4294000000);
  return String(a[0] % 1000000).padStart(6, "0");
}

// Constant-time comparison via SHA-256 digests.
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

// Encrypts something other people trust us with, using a key made from TRIGGER_TOKEN: a copy of the
// database alone doesn't give it away. `owner` ties it to one person's row. Changing TRIGGER_TOKEN
// makes it unreadable, and it has to be entered again.
const sealKey = async (secret) => crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode(`seal:${secret}`)), "AES-GCM", false, ["encrypt", "decrypt"]);
export async function seal(secret, text, owner) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return `${hex(iv)}.${hex(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(owner) }, await sealKey(secret), enc.encode(text)))}`;
}
export async function open(secret, sealed, owner) {
  const [iv, data] = sealed.split(".").map((s) => Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(owner) }, await sealKey(secret), data));
}

export const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
// Cloudflare's free plan stops the database at a daily number of rows read or written, until midnight UTC.
export const isDailyLimit = (e) => /exceeded D1's .*daily row (read|write) limit/i.test(e?.message);
// An error with values in it, as fail(429, "Try again in {n} min.", { n }). The text and values are also
// sent apart, for the dashboard to translate.
export const fail = (status, key, vars) => json({ error: key.replace(/\{(\w+)\}/g, (_, k) => vars[k]), key, vars }, status);
export const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
// A short name someone typed ("Mum's flat", or their own). Null when left empty.
export const cleanName = (s) => [...String(s ?? "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()].slice(0, 30).join("").trim() || null;
export const lowerEmail = (e) => String(e ?? "").trim().toLowerCase();
export const validEmail = (e) => e.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(e);
