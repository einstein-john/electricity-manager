// Notifications on people's own devices, with standard web push (no app store, no extra service).
// The browser gives each device an address at Google, Apple, Mozilla or Microsoft; we encrypt a
// message for that device (RFC 8291) and sign the request with our own key pair (VAPID, RFC 8292).
import { translator } from "./i18n.js";
import { json, parse } from "./util.js";

export const MAX_DEVICES = 5; // per person; BATCH in meter.js counts on it
const HOSTS = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/;
const TTL = 24 * 3600; // seconds a message waits for a phone that is off
const JWT_HOURS = 12;

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) { out.set(new Uint8Array(p), at); at += p.byteLength; }
  return out;
};

// Our key pair is made on first use and kept in the database, so there's nothing to set up and
// nothing secret in the code. Replacing it would turn notifications off on every device.
export async function vapid(db) {
  const read = async () => parse((await db.prepare("SELECT value FROM meta WHERE key = 'vapid'").first())?.value);
  let keys = await read();
  if (!keys.publicKey) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const value = JSON.stringify({ publicKey: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), jwk: await crypto.subtle.exportKey("jwk", pair.privateKey) });
    await db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid', ?)").bind(value).run();
    keys = await read(); // another request may have got there first
  }
  return keys;
}

// The signed token for one push service. Apple asks for the same one to be reused for at least an
// hour, so it's kept until it's nearly out of date.
async function authorization(env, origin, keys) {
  const db = env.DB, now = Math.floor(Date.now() / 1000), key = `vapid_jwt:${origin}`;
  let { jwt, exp } = parse((await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first())?.value);
  if (!jwt || exp < now + 3600) {
    exp = now + JWT_HOURS * 3600;
    const part = (o) => b64(enc.encode(JSON.stringify(o)));
    const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp, sub: env.PUSH_CONTACT })}`;
    const priv = await crypto.subtle.importKey("jwk", keys.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    jwt = `${unsigned}.${b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, enc.encode(unsigned)))}`;
    await db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").bind(key, JSON.stringify({ jwt, exp })).run();
  }
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

async function hkdf(salt, secret, info, bytes) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8);
}

// aes128gcm content encoding (RFC 8188) with the web push key schedule (RFC 8291).
async function encrypt(device, text) {
  const theirs = unb64(device.p256dh);
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ours = await crypto.subtle.exportKey("raw", pair.publicKey);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await importDeviceKey(theirs) }, pair.privateKey, 256);
  const secret = await hkdf(unb64(device.auth), shared, concat(enc.encode("WebPush: info\0"), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, secret, enc.encode("Content-Encoding: nonce\0"), 12);
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, concat(enc.encode(text), new Uint8Array([2]))); // 2 = last record
  return concat(salt, new Uint8Array([0, 0, 16, 0, 65]), ours, body); // record size 4096, key length 65
}

const importDeviceKey = (raw) => crypto.subtle.importKey("raw", raw, { name: "ECDH", namedCurve: "P-256" }, false, []);

// Sends to one device. A device whose address no longer works is forgotten.
async function sendTo(env, device, keys, { title, body, detail, tag, meter }) {
  const r = await fetch(device.endpoint, {
    method: "POST",
    headers: {
      authorization: await authorization(env, new URL(device.endpoint).origin, keys),
      "content-type": "application/octet-stream", "content-encoding": "aes128gcm", ttl: String(TTL), urgency: "high",
    },
    body: await encrypt(device, JSON.stringify({ title, body: device.amounts && detail ? detail : body, tag, meter })),
  });
  if (r.ok) return;
  if (r.status === 404 || r.status === 410) await env.DB.prepare("DELETE FROM push_devices WHERE endpoint = ?").bind(device.endpoint).run();
  throw Object.assign(new Error(`Push HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`), { gone: r.status === 404 || r.status === 410 });
}

// Sends to all of one person's devices. `sent` is how many push services accepted it.
export async function sendPush(env, user, message, limit = MAX_DEVICES) {
  const { results } = await env.DB.prepare("SELECT * FROM push_devices WHERE user_id = ? ORDER BY seen_at DESC LIMIT ?").bind(user.id, limit).all();
  if (!results.length) return { sent: 0, errors: [] };
  const keys = await vapid(env.DB);
  const done = await Promise.allSettled(results.map((d) => sendTo(env, d, keys, message)));
  return {
    sent: done.filter((r) => r.status === "fulfilled").length,
    errors: done.filter((r) => r.status === "rejected" && !r.reason?.gone).map((r) => String(r.reason?.message || r.reason)),
  };
}

// /app/push, for the signed-in person's current device:
//   PUT    {endpoint, p256dh, auth, amounts} -> send a first notification, and turn on if that works
//   POST   {endpoint, amounts?}              -> is this device on for me? Optionally change `amounts`
//   DELETE {endpoint}                        -> turn off
export async function pushDevice(env, user, session, method, body) {
  const db = env.DB, now = Date.now();
  const endpoint = String(body.endpoint ?? "");
  if (method === "DELETE") {
    await db.prepare("DELETE FROM push_devices WHERE endpoint = ? AND user_id = ?").bind(endpoint, user.id).run();
    return json({ on: false });
  }
  if (method === "POST") {
    const amounts = typeof body.amounts === "boolean" ? Number(body.amounts) : null;
    const row = await db.prepare("UPDATE push_devices SET seen_at = ?1, session_hash = ?2, amounts = COALESCE(?3, amounts) WHERE endpoint = ?4 AND user_id = ?5 AND EXISTS (SELECT 1 FROM sessions WHERE hash = ?2) RETURNING amounts")
      .bind(now, session, amounts, endpoint, user.id).first();
    return json({ on: Boolean(row), amounts: Boolean(row?.amounts) });
  }
  if (method !== "PUT") return json({ error: "Not found" }, 404);

  const device = { endpoint, p256dh: String(body.p256dh ?? ""), auth: String(body.auth ?? ""), amounts: body.amounts === true ? 1 : 0 };
  if (!(await validDevice(device))) return json({ error: "This browser's notifications aren't supported" }, 400);
  const t = translator(user.lang);
  try {
    await sendTo(env, device, await vapid(db), { title: t("Notifications are on"), body: t("VoltWise will tell you here when something needs your attention."), tag: "voltwise" });
  } catch (e) {
    console.error(e.message);
    return json({ error: "The first notification couldn't be sent, so they're still off. Try again in a few minutes." }, 502);
  }
  // Saved only once it works, so a failed try never pushes out a working device. The session is
  // checked again here in case the person signed out or was removed in the meantime.
  const [saved] = await db.batch([
    // The same browser may have been used by someone else before: the device always moves to whoever turned it on last.
    db.prepare(`INSERT OR REPLACE INTO push_devices (endpoint, user_id, session_hash, p256dh, auth, amounts, seen_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM sessions WHERE hash = ?3 AND user_id = ?2)`)
      .bind(endpoint, user.id, session, device.p256dh, device.auth, device.amounts, now),
    // Over the limit, the devices that haven't opened the app for longest make room.
    db.prepare("DELETE FROM push_devices WHERE user_id = ?1 AND endpoint NOT IN (SELECT endpoint FROM push_devices WHERE user_id = ?1 ORDER BY seen_at DESC, rowid DESC LIMIT ?2)")
      .bind(user.id, MAX_DEVICES),
  ]);
  if (!saved.meta.changes) return json({ error: "signed-out" }, 401);
  return json({ on: true, amounts: Boolean(device.amounts) });
}

// Only the browsers' real push services, so the Worker can't be made to call other addresses.
async function validDevice({ endpoint, p256dh, auth }) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || u.port || u.username || !HOSTS.test(u.hostname) || endpoint.length > 1000) return false;
    if (unb64(auth).length !== 16) return false;
    await importDeviceKey(unb64(p256dh)); // throws unless it's a real P-256 key
    return true;
  } catch { return false; }
}
