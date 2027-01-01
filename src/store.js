// Everything that touches the database (D1). Meters, readings and the one-time move from KV.
import { KEEP_CHANGES_DAYS, KEEP_HOURS } from "./report.js";
import { KEEP_DAYS } from "./postpaid.js";
import { parse, lowerEmail } from "./util.js";

const HOUR = 3600e3;
export const KEEP_MESSAGE = 12 * 3600e3; // after that an alert says something that may not be true any more
const hydrate = (m) => m && { ...m, status: parse(m.status), corrections: cleanCorrections(parse(m.corrections)) || { payments: [], chargeAt: [] } };

export const MAX_METERS = 5; // per person, so one login can't use up the readings everyone shares

// The meters a person follows, oldest first, each with its newest amount (`latest`): their own, and
// the ones in apartments they joined. `manager` says which; one with people in it has them in `people`.
export async function followedMeters(db, userId) {
  const { results } = await db.prepare(
    `SELECT m.*, (SELECT b FROM readings r WHERE r.meter_id = m.id ORDER BY t DESC LIMIT 1) AS latest FROM meters m
     LEFT JOIN meter_people p ON p.meter_id = m.id AND p.user_id = ?1
     WHERE m.id IN (SELECT id FROM meters WHERE user_id = ?1 UNION SELECT meter_id FROM meter_people WHERE user_id = ?1) AND m.active = 1
     ORDER BY CASE WHEN m.user_id = ?1 THEN m.added_at ELSE p.joined_at END, m.id`,
  ).bind(userId).all();
  const people = await peopleOf(db, results.map((m) => m.id));
  return results.map((m) => {
    const all = people.get(m.id) || [], manager = m.user_id === userId;
    return {
      ...hydrate(m), manager, shared: all.length > 1, mine: parse(all.find((p) => p.user_id === userId)?.status),
      people: all.map((p) => ({ id: p.user_id, name: p.name, manager: p.user_id === m.user_id, you: p.user_id === userId, ...(manager ? { email: p.email } : {}) })),
    };
  });
}

// Everyone in these apartments, by meter id: the manager first, then in the order they joined.
export async function peopleOf(db, meterIds) {
  const by = new Map();
  if (!meterIds.length) return by;
  const { results } = await db.prepare(
    `SELECT p.*, u.email, u.lang, u.is_owner FROM meter_people p JOIN users u ON u.id = p.user_id JOIN meters m ON m.id = p.meter_id
     WHERE p.meter_id IN (${meterIds.map(() => "?").join(",")}) ORDER BY p.user_id = m.user_id DESC, p.joined_at, p.user_id`,
  ).bind(...meterIds).all();
  for (const p of results) by.set(p.meter_id, [...(by.get(p.meter_id) || []), p]);
  return by;
}

// SQL for how many meters someone follows, leaving out one number. Both are SQL themselves.
export const countOthers = (user, account) => `((SELECT COUNT(*) FROM meters x WHERE x.user_id = ${user} AND x.active = 1 AND x.account <> ${account})
  + (SELECT COUNT(*) FROM meter_people y JOIN meters x ON x.id = y.meter_id WHERE y.user_id = ${user} AND x.user_id <> ${user} AND x.active = 1 AND x.account <> ${account}))`;
export const countMeters = async (db, userId) => (await db.prepare(`SELECT ${countOthers("?1", "''")} AS n`).bind(userId).first()).n;
export const owner = (db) => db.prepare("SELECT * FROM users WHERE is_owner = 1").first();
// Only a preference: a problem saving it must never stop someone from using the app.
export const saveLang = (db, userId, lang) => db.prepare("UPDATE users SET lang = ? WHERE id = ?").bind(lang, userId).run().catch((e) => console.error(e.message));
export const nextHour = (now) => (Math.floor(now / HOUR) + 1) * HOUR;

// Takes up to `limit` meters whose reading is due: the owner's first, then the longest-waiting. Only one
// per person each time, so someone with several can't hold up the others. Claiming moves them
// 15 minutes on in the same statement, so overlapping runs never read a meter twice, and one
// whose run dies is picked up again.
export async function claimDue(db, now, limit) {
  const { results } = await db.prepare(
    `UPDATE meters SET next_read_at = ?1 WHERE id IN
       (SELECT id FROM (SELECT id, user_id, next_read_at, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY next_read_at, id) AS n FROM meters WHERE active = 1 AND next_read_at <= ?2)
        WHERE n = 1 ORDER BY user_id = (SELECT id FROM users WHERE is_owner = 1) DESC, next_read_at, id LIMIT ?3)
     RETURNING *`,
  ).bind(now + 15 * 60e3, now, limit).all();
  return results.map(hydrate);
}

export const usersById = async (db, ids) => {
  if (!ids.length) return new Map();
  const { results } = await db.prepare(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  return new Map(results.map((u) => [u.id, u]));
};

// What someone in an apartment was last sent. Only these fields change; the rest stays.
export const personWrite = (db, meterId, userId, status) => db.prepare("UPDATE meter_people SET status = json_patch(status, ?) WHERE meter_id = ? AND user_id = ?").bind(JSON.stringify(status), meterId, userId);
// What someone was sent, kept where their current role says: a manager's is in the meter's own status.
export const saveSent = (db, meterId, userId, what) => db.batch([
  db.prepare("UPDATE meters SET status = json_patch(status, ?) WHERE id = ? AND user_id = ?").bind(JSON.stringify(what), meterId, userId),
  db.prepare("UPDATE meter_people SET status = json_patch(status, ?1) WHERE meter_id = ?2 AND user_id = ?3 AND user_id <> (SELECT user_id FROM meters WHERE id = ?2)").bind(JSON.stringify(what), meterId, userId),
]);
// A message for one person, sent by sendWaiting (meter.js). With a meter, only while they're in it.
export const queue = (db, userId, meterId, message, now) => db.prepare(
  `INSERT INTO outbox (id, user_id, meter_id, message, next_at, expires_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6
   WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2) AND (?3 IS NULL OR EXISTS (SELECT 1 FROM meter_people WHERE meter_id = ?3 AND user_id = ?2))`,
).bind(crypto.randomUUID(), userId, meterId, JSON.stringify(message), now, now + KEEP_MESSAGE);

// Takes up to `limit` messages that are due, oldest first. Like claimDue, claiming moves them on in the
// same statement: a message that couldn't be sent is tried again after 15 minutes.
export async function claimWaiting(db, now, limit) {
  const [, { results }] = await db.batch([
    db.prepare("DELETE FROM outbox WHERE expires_at <= ? OR tries >= 5").bind(now),
    db.prepare("UPDATE outbox SET tries = tries + 1, next_at = ?1 + 900000 WHERE id IN (SELECT id FROM outbox WHERE next_at <= ?1 ORDER BY next_at, rowid LIMIT ?2) RETURNING *").bind(now, limit),
  ]);
  return results.map((r) => ({ ...r, message: parse(r.message) }));
}
// Leaving or being removed deletes what waits for someone, also when a run has just claimed it.
export const stillWaiting = async (db, id) => Boolean(await db.prepare("SELECT 1 FROM outbox WHERE id = ?").bind(id).first());
export const sentWaiting = (db, id) => db.prepare("DELETE FROM outbox WHERE id = ?").bind(id).run();

// `along`: statements that have to happen together with it, or not at all.
export const saveStatus = (db, meterId, status, along = []) => db.batch([...along, db.prepare("UPDATE meters SET status = ? WHERE id = ?").bind(JSON.stringify(status), meterId)]);
// Whether someone still sees a meter: it's theirs, or they're in its apartment.
export const stillFollows = async (db, meterId, userId) => Boolean(await db.prepare(
  "SELECT 1 FROM meters WHERE id = ?1 AND active = 1 AND (user_id = ?2 OR EXISTS (SELECT 1 FROM meter_people WHERE meter_id = ?1 AND user_id = ?2))",
).bind(meterId, userId).first());
// Whether it's still followed, and managed by the same person.
export const stillManages = async (db, meterId, userId) => Boolean(await db.prepare("SELECT 1 FROM meters WHERE id = ? AND user_id = ? AND active = 1").bind(meterId, userId).first());
export const scheduleNext = (db, meterId, at) => db.prepare("UPDATE meters SET next_read_at = ? WHERE id = ?").bind(at, meterId).run();

export const addReading = (db, meterId, t, reading, type = "prepaid") => (type === "postpaid" ? addPostpaid(db, meterId, t, reading) : db.batch([
  // Not if its owner deleted their account while Kıb-Tek was answering. The same goes for every EXISTS below.
  db.prepare("INSERT OR REPLACE INTO readings (meter_id, t, b, active) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM meters WHERE id = ?1)").bind(meterId, t, reading.balance, reading.active ? 1 : 0),
  // After KEEP_HOURS a reading goes if the balance was the same before and after it. What's left is
  // both ends of every change, about 3 a day, so usage can still be worked out exactly. It looks a
  // week back, not at everything, because this runs with every reading.
  db.prepare(
    `DELETE FROM readings WHERE meter_id = ?1 AND t IN (
       SELECT t FROM readings WHERE meter_id = ?1 AND t < ?4 UNION ALL
       SELECT r.t FROM readings r WHERE r.meter_id = ?1 AND r.t >= ?2 AND r.t < ?3
       AND r.b = (SELECT p.b FROM readings p WHERE p.meter_id = ?1 AND p.t < r.t ORDER BY p.t DESC LIMIT 1)
       AND r.b = (SELECT n.b FROM readings n WHERE n.meter_id = ?1 AND n.t > r.t ORDER BY n.t LIMIT 1))`,
  ).bind(meterId, t - (KEEP_HOURS + 7 * 24) * HOUR, t - KEEP_HOURS * HOUR, t - KEEP_CHANGES_DAYS * 24 * HOUR),
]));

// Postpaid amounts change about once a month, so a reading is stored only when something changed.
// The last known amount from before the cut-off stays as the starting point, or the next rise
// wouldn't be seen as a new bill.
const addPostpaid = (db, meterId, t, { due, active }) => db.batch([
  db.prepare(
    `INSERT OR REPLACE INTO readings (meter_id, t, b, active) SELECT ?1, ?2, ?3, ?4
     WHERE NOT EXISTS (SELECT 1 FROM (SELECT b, active FROM readings WHERE meter_id = ?1 ORDER BY t DESC LIMIT 1) WHERE b IS ?3 AND active IS ?4)
       AND EXISTS (SELECT 1 FROM meters WHERE id = ?1)`,
  ).bind(meterId, t, due, active === null ? null : active ? 1 : 0),
  db.prepare("DELETE FROM readings WHERE meter_id = ?1 AND t < (SELECT MAX(t) FROM readings WHERE meter_id = ?1 AND b IS NOT NULL AND t < ?2)").bind(meterId, t - KEEP_DAYS * 24 * HOUR),
]);

export async function getPostpaid(db, meterId) {
  const { results } = await db.prepare("SELECT t, b, active FROM readings WHERE meter_id = ? ORDER BY t").bind(meterId).all();
  return results.map((r) => ({ t: r.t, due: r.b, active: r.active === null ? null : r.active === 1 }));
}

export async function getReadings(db, meterId, since = 0) {
  const { results } = await db.prepare("SELECT t, b FROM readings WHERE meter_id = ? AND t >= ? ORDER BY t").bind(meterId, since).all();
  return results;
}

export async function getChanges(db, meterId, before) {
  const { results } = await db.prepare("SELECT t, b FROM readings WHERE meter_id = ? AND t < ? AND b IS NOT NULL ORDER BY t").bind(meterId, before).all();
  return results.map((r) => [r.t, r.b]);
}

// Adds this number to the meters a person follows and returns its id, or null when they already have
// MAX_METERS or no longer have an account. A number they had before comes back with its history.
export async function addMeter(db, userId, account, reading, now, type = "prepaid", name = null) {
  const status = { lastRunAt: new Date(now).toISOString(), lastOk: true, lastError: null, warningLimit: reading.warningLimit, deductionsToldTo: now };
  const [, saved] = await db.batch([
    // The same number is either prepaid or postpaid, never both.
    db.prepare("UPDATE meters SET active = 0 WHERE user_id = ? AND account = ? AND type <> ?").bind(userId, account, type),
    db.prepare(
      `INSERT INTO meters (id, user_id, account, type, active, next_read_at, status, name, added_at) SELECT ?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8
       WHERE ${countOthers("?2", "?3")} < ?9 AND EXISTS (SELECT 1 FROM users WHERE id = ?2)
       ON CONFLICT (user_id, account, type) DO UPDATE SET active = 1, next_read_at = excluded.next_read_at, status = excluded.status,
         name = COALESCE(excluded.name, name), added_at = excluded.added_at
       RETURNING id`,
    ).bind(crypto.randomUUID(), userId, account, type, nextHour(now), JSON.stringify(status), name, now, MAX_METERS),
    // If they switched between prepaid and postpaid, the people they share it with come along, and so
    // does what waits to be sent to them.
    db.prepare(
      `UPDATE outbox SET message = json_replace(message, '$.push.meter', (SELECT id FROM meters WHERE user_id = ?1 AND account = ?2 AND type = ?3))
       WHERE meter_id IN (SELECT id FROM meters WHERE user_id = ?1 AND account = ?2 AND type <> ?3)`,
    ).bind(userId, account, type),
    ...["meter_people", "meter_invites", "outbox"].map((table) => db.prepare(
      `UPDATE OR REPLACE ${table} SET meter_id = (SELECT id FROM meters WHERE user_id = ?1 AND account = ?2 AND type = ?3)
       WHERE meter_id IN (SELECT id FROM meters WHERE user_id = ?1 AND account = ?2 AND type <> ?3)`,
    ).bind(userId, account, type)),
  ]);
  const id = saved.results[0]?.id ?? null;
  if (id) await addReading(db, id, now, reading, type);
  return id;
}

// Deletes a person and everything stored about them. A new table with people's data has to be added
// here. Two things stay, with nothing in them that says who it was, because the limits against
// flooding count them: sign-in requests (cleared after a day) and the number of a feedback issue.
// `first`: what has to happen to the apartments they're in (leaveAll in apartment.js).
export async function deleteUser(db, { id, email }, first = []) {
  const mine = (table) => db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(id);
  await db.batch([
    ...first,
    ...["meter_people", "meter_invites", "outbox"].map((table) => db.prepare(`DELETE FROM ${table} WHERE meter_id IN (SELECT id FROM meters WHERE user_id = ?)`).bind(id)),
    db.prepare("DELETE FROM readings WHERE meter_id IN (SELECT id FROM meters WHERE user_id = ?)").bind(id),
    ...["meter_people", "meter_invites", "outbox", "meters", "sessions", "push_devices", "telegram_bots", "lookups"].map(mine),
    db.prepare("UPDATE feedback SET user_id = '' WHERE user_id = ?").bind(id),
    db.prepare("UPDATE logins SET email = '', used = 1 WHERE email = ?").bind(email), // links already sent stop working
    db.prepare("DELETE FROM members WHERE email = ?").bind(email),
    db.prepare("DELETE FROM users WHERE id = ? AND is_owner = 0").bind(id),
  ]);
}

export function cleanCorrections(c) {
  if (!c || typeof c !== "object") return null;
  const iso = (t) => typeof t === "string" && !Number.isNaN(Date.parse(t));
  const payments = Array.isArray(c.payments) ? c.payments : [];
  const chargeAt = Array.isArray(c.chargeAt) ? c.chargeAt : [];
  if (!payments.every((p) => p && iso(p.time) && typeof p.paid === "number" && (p.cleared === undefined || typeof p.cleared === "number"))) return null;
  if (!chargeAt.every(iso)) return null;
  return {
    payments: payments.map((p) => ({ time: p.time, paid: p.paid, cleared: p.cleared || 0, ...(typeof p.note === "string" ? { note: p.note.slice(0, 200) } : {}) })),
    chargeAt,
  };
}

// First run on the new database: creates the owner and copies the single-meter data out of KV.
// It's one transaction and the meta row can only be inserted once, so it can't half-finish or
// run twice. KV is left as it was. OWNER_EMAIL can be set or changed later.
let ready = null;
export async function ensureOwner(env) {
  const db = env.DB;
  const email = lowerEmail(env.OWNER_EMAIL) || null;
  if (ready === db) return;
  let me = await owner(db);
  if (!me) {
    const kv = env.READINGS;
    const [account, history, status, corrections] = kv
      ? await Promise.all([kv.get("account"), kv.get("history", "json"), kv.get("status", "json"), kv.get("corrections", "json")])
      : [];
    const number = account || env.ACCOUNT_NUMBER;
    const userId = crypto.randomUUID(), meterId = crypto.randomUUID();
    const work = [
      db.prepare("INSERT INTO meta (key, value) VALUES ('owner_created', ?)").bind(new Date().toISOString()),
      db.prepare("INSERT INTO users (id, email, is_owner, created_at) VALUES (?, ?, 1, ?)").bind(userId, email, Date.now()),
    ];
    if (number) {
      work.push(
        db.prepare("INSERT INTO meters (id, user_id, account, low_limit, status, corrections) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(meterId, userId, number, Number(env.LOW_BALANCE_TL) || null, JSON.stringify(status || {}), JSON.stringify(cleanCorrections(corrections) || {})),
        db.prepare("INSERT OR IGNORE INTO readings (meter_id, t, b) SELECT ?1, value ->> 't', value ->> 'b' FROM json_each(?2)").bind(meterId, JSON.stringify(history || [])),
      );
    }
    try { await db.batch(work); } catch (e) { if (!(await owner(db))) throw e; } // another run got there first
    me = await owner(db);
  }
  if (email && me.email !== email) {
    // If that address already signed up as an ordinary user, the owner's login wins.
    await db.batch([
      db.prepare("UPDATE users SET email = NULL WHERE email = ? AND is_owner = 0").bind(email),
      db.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, me.id),
      db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(me.id),
      db.prepare("DELETE FROM push_devices WHERE user_id = ?").bind(me.id),
      db.prepare("DELETE FROM telegram_bots WHERE user_id = ?").bind(me.id),
    ]);
  }
  ready = db;
}
