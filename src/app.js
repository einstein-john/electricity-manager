// The API the dashboard calls for signed-in people (/app/*). Only the dashboard's server can
// reach it: index.js has already checked the service token. The visitor's session comes in
// x-session, and every query below is tied to that session's user.
import { apartment, dropMeter, join, leaveAll, MAX_PEOPLE, onlyManager } from "./apartment.js";
import { feedbackReady, sendFeedback } from "./feedback.js";
import { isLang, translator } from "./i18n.js";
import { fetchAccount } from "./kibtek.js";
import { channels, sendEmail } from "./notify.js";
import { pushDevice, vapid } from "./push.js";
import { addMeter, deleteUser, followedMeters, MAX_METERS, saveLang } from "./store.js";
import { botFor, describe, telegramSetup } from "./telegram.js";
import { history, sendReport, skipOldAlerts, summary } from "./meter.js";
import { cleanName, fail, isDailyLimit, json, lowerEmail, randomCode, randomToken, sha256, validEmail } from "./util.js";

const LOGIN_TTL = 15 * 60e3;
const SESSION_TTL = 90 * 24 * 3600e3;
const MAX_CODE_TRIES = 5;
const LOGINS_PER_EMAIL = 5, LOGINS_PER_IP = 15; // an hour
const NEW_EMAILS_PER_DAY = 40; // to addresses with no account yet, all together
const LOOKUPS_PER_DAY = 5;

export async function app(request, env, path) {
  const route = `${request.method} ${path}`;
  const body = request.method === "GET" ? {} : (await request.json().catch(() => null)) || {};
  const lang = isLang(request.headers.get("x-lang")) ? request.headers.get("x-lang") : null; // what the app is shown in
  if (route === "POST /login") return login(env, body, lang, request.headers.get("x-client-ip") || "unknown");
  if (route === "POST /verify") return verify(env, body);

  const session = request.headers.get("x-session") || "";
  const hash = session ? await sha256(session) : "";
  const user = hash && (await env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires_at > ?").bind(hash, Date.now()).first());
  if (!user) return json({ error: "signed-out" }, 401);

  if (route === "POST /logout") {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(hash),
      env.DB.prepare("DELETE FROM push_devices WHERE session_hash = ?").bind(hash),
    ]);
    return json({ ok: true });
  }
  if (route === "DELETE /account") {
    // The owner's account holds the whole app together, and would be made again on the next run.
    if (user.is_owner) return json({ error: "The owner's account can't be deleted" }, 400);
    await leaveAll(env.DB, user, body.shared, (first) => deleteUser(env.DB, user, first));
    return json({ ok: true });
  }
  if (route === "PUT /lang") {
    if (!isLang(body.lang)) return json({ error: "Not found" }, 404);
    await saveLang(env.DB, user.id, body.lang);
    return json({ ok: true });
  }
  if (route === "POST /feedback") return sendFeedback(env, user, body);
  if (path === "/push") return pushDevice(env, user, hash, request.method, body);
  if (path === "/telegram") return telegramSetup(env, user, request.method, body);
  if (path === "/members" && user.is_owner) return members(request.method, env, body);

  if (path === "/join") return join(env, user, request.method, body);

  // Which meter this is about. Looked for among the person's own, so an id from someone else finds nothing.
  const meters = await followedMeters(env.DB, user.id);
  if (route === "PUT /meter") return putMeter(env, user, meters, body);
  const id = request.method === "GET" ? new URL(request.url).searchParams.get("meter") : body.meter;
  const meter = id ? meters.find((m) => m.id === id) : meters[0];
  if (route === "GET /data") {
    if (!user.lang && lang) { user.lang = lang; await saveLang(env.DB, user.id, lang); }
    const bot = await botFor(env, user), to = channels(env, user, bot);
    const me = { email: user.email, owner: Boolean(user.is_owner), inviteOnly: !isOpen(env), lang: user.lang };
    return json({ user: me, feedback: feedbackReady(env), pushKey: (await vapid(env.DB)).publicKey, telegram: describe(env, user, bot), channels: { telegram: to.telegram, email: to.email.length > 0 }, ...(await meterData(env, user, meters, meter ?? meters[0])) });
  }
  const gone = () => json({ error: "You don't follow this meter any more. Reload the page." }, 404);
  if (!meter) return id ? gone() : json({ error: "Add your electricity number first" }, 409);
  if (["POST /invites", "DELETE /invites", "DELETE /people", "PUT /manager"].includes(route)) return id ? apartment(route, env.DB, user, meter, body) : json({ error: "Which meter?" }, 400);
  if (["PATCH /meter", "PUT /limit"].includes(route) && !meter.manager) return onlyManager();
  if (route === "PATCH /meter") {
    await env.DB.prepare("UPDATE meters SET name = ? WHERE id = ?").bind(cleanName(body.name), meter.id).run();
    return json({ ok: true });
  }
  if (route === "DELETE /meter") {
    if (!id) return json({ error: "Which meter?" }, 400);
    return dropMeter(env.DB, user, meter, body.then);
  }
  if (route === "PUT /limit") {
    const limit = Number(body.limit);
    if (typeof body.limit !== "number" || !(limit >= 0 && limit <= 100000)) return json({ error: "Enter an amount in TL" }, 400);
    await env.DB.prepare("UPDATE meters SET low_limit = ? WHERE id = ?").bind(Math.round(limit * 100) / 100, meter.id).run();
    return json({ ok: true });
  }
  if (route === "POST /report") {
    const wait = await cooldown(env, meter);
    if (wait) return fail(429, "A report was sent recently. Try again in {n} min.", { n: Math.ceil(wait / 60) });
    try {
      const out = await sendReport(env, user, meter);
      if (!out) return gone();
      return json({ balance: out.reading.balance, due: out.reading.due, sent: out.sent, errors: out.errors.length ? ["The report couldn't be sent. Try again later."] : [] });
    } catch (e) {
      if (isDailyLimit(e)) throw e;
      console.error(e.message);
      return json({ error: "Kıb-Tek didn't answer. Try again in a few minutes." }, 502);
    }
  }
  return json({ error: "Not found" }, 404);
}

const meterData = async (env, user, meters, meter) => ({
  meters: meters.map(summary), maxMeters: MAX_METERS, maxPeople: MAX_PEOPLE,
  ...(meter ? { meter: meter.id, invites: await waitingInvites(env.DB, user, meter), ...(await history(env, user, meter)) } : { account: null }),
});

// Invitations nobody has used yet, for everyone in the apartment to see.
async function waitingInvites(db, user, meter) {
  if (!meter.people.length) return [];
  const { results } = await db.prepare("SELECT id, user_id, expires_at FROM meter_invites WHERE meter_id = ? AND expires_at > ? ORDER BY expires_at").bind(meter.id, Date.now()).all();
  return results.map((i) => ({ id: i.id, by: meter.people.find((p) => p.id === i.user_id)?.name ?? null, until: i.expires_at, canCancel: meter.manager || i.user_id === user.id }));
}

const isOpen = (env) => env.SIGNUP === "open";

const hasAccount = async (env, email) =>
  email === lowerEmail(env.OWNER_EMAIL) || Boolean(await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first());

async function allowed(env, email) {
  if (isOpen(env) || (email && email === lowerEmail(env.OWNER_EMAIL))) return true;
  return Boolean(await env.DB.prepare("SELECT 1 FROM members WHERE email = ?").bind(email).first());
}

// Emails a sign-in link and a 6-digit code. The code is for people who use VoltWise from their
// home screen, where a link would open in the browser instead. The answer is the same whether or
// not the address is allowed, so this can't be used to find out who has an account.
async function login(env, body, lang, ip) {
  const db = env.DB, now = Date.now();
  const email = lowerEmail(body.email);
  if (!validEmail(email)) return json({ error: "That email address doesn't look right" }, 400);
  let origin;
  try { origin = new URL(body.appUrl).origin; } catch { return json({ error: "appUrl required" }, 400); }

  await db.prepare("DELETE FROM logins WHERE created_at < ?").bind(now - 24 * 3600e3).run();
  const id = randomToken(), token = randomToken(), code = randomCode();
  const [tokenHash, codeHash] = await Promise.all([sha256(token), sha256(`${id}:${code}`)]);
  // Counting and recording in one statement, so parallel requests can't slip past the limits.
  const saved = await db.prepare(
    `INSERT INTO logins (id, email, token_hash, code_hash, ip, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
     WHERE (SELECT COUNT(*) FROM logins WHERE email = ?2 AND created_at > ?8) < ?9
       AND (SELECT COUNT(*) FROM logins WHERE ip = ?5 AND created_at > ?8) < ?10`,
  ).bind(id, email, tokenHash, codeHash, ip, now, now + LOGIN_TTL, now - 3600e3, LOGINS_PER_EMAIL, LOGINS_PER_IP).run();
  if (!saved.meta.changes) return json({ error: "Too many sign-in emails. Try again in an hour." }, 429);

  if (await allowed(env, email)) {
    // Resend's free plan sends 100 emails a day. A flood of made-up sign-ups must not use them all
    // up and lock out the people who already have an account, so newcomers share a smaller part.
    if (!(await hasAccount(env, email))) {
      const { n } = await db.prepare("SELECT COUNT(*) AS n FROM logins l WHERE created_at > ? AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email = l.email)").bind(now - 24 * 3600e3).first();
      if (n > NEW_EMAILS_PER_DAY) return json({ error: "Too many people are signing up today. Try again tomorrow." }, 429);
    }
    const link = `${origin}/signin#${token}`;
    const t = translator(lang);
    try {
      await sendEmail(env, { to: [email], subject: t("{code} is your VoltWise code", { code }), ...loginEmail(link, code, t) });
    } catch (e) {
      console.error(e.message);
      return json({ error: "The email couldn't be sent. Try again in a few minutes." }, 502);
    }
  }
  return json({ id, inviteOnly: !isOpen(env) });
}

const loginEmail = (link, code, t) => ({
  text: `${t("Sign in to VoltWise")}:\n${link}\n\n${t("Or type this code in the app:")} ${code}\n\n${t("Both work once, for 15 minutes. If you didn't ask for this, ignore this email.")}`,
  html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#141414;max-width:440px">
<p style="font-size:22px;font-weight:bold">${t("Sign in to VoltWise")}</p>
<p><a href="${link}" style="display:inline-block;background:#141414;color:#ffffff;text-decoration:none;padding:14px 24px;border-radius:12px;font-weight:bold">${t("Sign in")}</a></p>
<p>${t("Or type this code in the app:")}</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:0">${code}</p>
<p style="color:#6b6b6b">${t("Both work once, for 15 minutes. If you didn't ask for this, ignore this email.")}</p></div>`,
});

// Accepts {token} from the link, or {id, code} typed in the app. Either one uses up both. `lang` comes
// along if the person chose a language before signing in.
async function verify(env, body) {
  const db = env.DB, now = Date.now();
  let row = null;
  if (typeof body.token === "string") {
    row = await db.prepare("UPDATE logins SET used = 1 WHERE token_hash = ? AND used = 0 AND expires_at > ? RETURNING email").bind(await sha256(body.token), now).first();
    if (!row) return json({ error: "This link has expired or was already used. Ask for a new one." }, 401);
  } else if (typeof body.id === "string" && typeof body.code === "string") {
    // The try is counted before the code is compared, so parallel guesses can't get extra tries.
    const l = await db.prepare("UPDATE logins SET attempts = attempts + 1 WHERE id = ? AND used = 0 AND expires_at > ? AND attempts < ? RETURNING code_hash, attempts").bind(body.id, now, MAX_CODE_TRIES).first();
    if (!l) return json({ error: "This code has expired. Ask for a new one.", expired: true }, 401);
    if ((await sha256(`${body.id}:${body.code.replace(/\D/g, "")}`)) !== l.code_hash) return json({ error: "That code isn't right. Check the email and try again.", expired: l.attempts >= MAX_CODE_TRIES }, 401);
    row = await db.prepare("UPDATE logins SET used = 1 WHERE id = ? AND used = 0 RETURNING email").bind(body.id).first();
  }
  // Asked again here: the invitation may have been taken back since the email went out.
  if (!row || !(await allowed(env, row.email))) return json({ error: "Ask for a new sign-in email." }, 401);

  const session = randomToken();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, ?, ?)").bind(crypto.randomUUID(), row.email, now),
    db.prepare("INSERT OR IGNORE INTO members (email, added_at) VALUES (?, ?)").bind(row.email, now),
    db.prepare("INSERT INTO sessions (hash, user_id, expires_at) SELECT ?, id, ? FROM users WHERE email = ?").bind(await sha256(session), now + SESSION_TTL, row.email),
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
  ]);
  if (isLang(body.lang)) {
    const { id } = await db.prepare("SELECT id FROM users WHERE email = ?").bind(row.email).first();
    await saveLang(db, id, body.lang);
  }
  return json({ session, maxAge: SESSION_TTL / 1000 });
}

// Checks the number with Kıb-Tek before saving it. Kıb-Tek shows a balance to anyone who has the
// number, so ownership can't be proven. What the app can do: ask the person to confirm it's
// theirs, never show the name or address, and limit how many numbers one person can try.
async function putMeter(env, user, meters, body) {
  const db = env.DB, now = Date.now();
  const account = String(body.account ?? "").replace(/[\s*-]/g, "");
  if (!/^\d{4,12}$/.test(account)) return json({ error: "Enter the digits of your electricity number" }, 400);
  if (body.type !== undefined && body.type !== "prepaid" && body.type !== "postpaid") return json({ error: "Choose how you pay" }, 400);
  if (body.mine !== true) return json({ error: "Confirm that this is your meter" }, 400);
  const name = cleanName(body.name);
  const current = meters.find((m) => m.account === account);
  const already = async () => {
    if (name && current.manager) await db.prepare("UPDATE meters SET name = ? WHERE id = ?").bind(name, current.id).run();
    return json({ ok: true, type: current.type, meter: current.id });
  };
  const full = () => fail(409, "You can follow up to {n} meters. Remove one first.", { n: MAX_METERS });
  if (current && (!current.manager || current.type === (body.type ?? current.type))) return already();
  if (!current && meters.length >= MAX_METERS) return full();

  const day = now - 24 * 3600e3;
  const counted = await db.prepare("INSERT INTO lookups (user_id, t) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM lookups WHERE user_id = ?1 AND t > ?3 AND kind = 'number') < ?4").bind(user.id, now, day, LOOKUPS_PER_DAY).run();
  if (!counted.meta.changes) return json({ error: "Too many numbers tried today. Try again tomorrow." }, 429);
  await db.prepare("DELETE FROM lookups WHERE t < ?").bind(day).run();

  const found = await findAccount(account, body.type ?? "prepaid");
  if (!found) return json({ error: "Kıb-Tek didn't find an account with this number. Check the number, or try again in a few minutes." }, 422);
  const { type, reading } = found;
  if (current?.type === type) return already();
  const id = await addMeter(db, user.id, account, reading, now, type, name);
  if (!id) {
    // Either they have the most meters allowed, or they deleted their account while Kıb-Tek was answering.
    const there = await db.prepare("SELECT 1 FROM users WHERE id = ?").bind(user.id).first();
    return there ? full() : json({ error: "signed-out" }, 401);
  }
  if (type === "postpaid") await skipOldAlerts(db, (await followedMeters(db, user.id)).find((m) => m.id === id), now);
  return json({ ok: true, type, meter: id });
}

// People don't always know how they pay, and Kıb-Tek only finds a number in its own section
// (prepaid or postpaid), so look in both. `first` is the section to try first. Two rounds,
// because Kıb-Tek sometimes answers without the account.
async function findAccount(account, first) {
  for (let round = 0; round < 2; round++) {
    if (round) await new Promise((r) => setTimeout(r, 1500));
    for (const type of [first, first === "prepaid" ? "postpaid" : "prepaid"]) {
      try {
        return { type, reading: await fetchAccount(account, { type, attempts: 1 }) };
      } catch (e) {
        console.error(`${type}: ${e.message}`);
      }
    }
  }
  return null;
}

// The owner's guest list. Taking someone off signs them out and stops reading their meters. An
// apartment they managed goes to someone else in it.
async function members(method, env, body) {
  const db = env.DB;
  const email = lowerEmail(body.email);
  if (method === "PUT" || method === "DELETE") {
    if (!validEmail(email)) return json({ error: "That email address doesn't look right" }, 400);
    if (method === "PUT") await db.prepare("INSERT OR IGNORE INTO members (email, added_at) VALUES (?, ?)").bind(email, Date.now()).run();
    else {
      if (email === lowerEmail(env.OWNER_EMAIL)) return json({ error: "You can't remove yourself" }, 400);
      const guest = await db.prepare("SELECT * FROM users WHERE email = ? AND is_owner = 0").bind(email).first();
      const remove = (first) => db.batch([
        ...first,
        db.prepare("DELETE FROM members WHERE email = ?").bind(email),
        db.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ? AND is_owner = 0)").bind(email),
        db.prepare("DELETE FROM push_devices WHERE user_id IN (SELECT id FROM users WHERE email = ? AND is_owner = 0)").bind(email),
        db.prepare("DELETE FROM telegram_bots WHERE user_id IN (SELECT id FROM users WHERE email = ? AND is_owner = 0)").bind(email),
        db.prepare("UPDATE meters SET active = 0 WHERE user_id IN (SELECT id FROM users WHERE email = ? AND is_owner = 0)").bind(email),
      ]);
      await (guest ? leaveAll(db, guest, null, remove) : remove([]));
    }
  } else if (method !== "GET") return json({ error: "Not found" }, 404);
  const { results } = await db.prepare(
    "SELECT m.email, u.id IS NOT NULL AS joined FROM members m LEFT JOIN users u ON u.email = m.email WHERE COALESCE(u.is_owner, 0) = 0 ORDER BY m.added_at",
  ).all();
  return json({ members: results.map((r) => ({ email: r.email, joined: Boolean(r.joined) })) });
}

async function cooldown(env, meter) {
  const every = Number(env.REPORT_COOLDOWN_SECONDS || 300);
  const { lastSent } = meter.manager ? meter.status : meter.mine; // each person in an apartment waits for their own
  const last = lastSent?.manual ? Date.parse(lastSent.at) || 0 : 0;
  return Math.max(0, Math.ceil(last / 1000 + every - Date.now() / 1000));
}
