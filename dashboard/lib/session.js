// Signed session cookie for the PIN login (HMAC-SHA256 via Web Crypto; works in middleware and routes).
export const COOKIE = "vw_session";
export const MAX_AGE = 30 * 24 * 3600; // 30 days

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Key derives from the PIN and token, so changing the PIN signs everyone out.
async function key() {
  const { SESSION_SECRET, DASHBOARD_PIN, TRIGGER_TOKEN } = process.env;
  const material = SESSION_SECRET || `${DASHBOARD_PIN}:${TRIGGER_TOKEN}:voltwise`;
  return crypto.subtle.importKey("raw", enc.encode(material), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(payload) {
  return b64url(await crypto.subtle.sign("HMAC", await key(), enc.encode(payload)));
}

export async function createSession() {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  return `${exp}.${await sign(String(exp))}`;
}

export async function verifySession(value) {
  if (!value || !process.env.DASHBOARD_PIN) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, await sign(exp));
}

export function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function clientIp(req) {
  return req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}
