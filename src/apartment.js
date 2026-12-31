// Shared apartments: one meter that several people follow. Whoever shares it is the manager
// (meters.user_id). Anyone in it can invite others; only the manager can remove people, rename it,
// change its warning level or hand it over. Every rule is checked here, not only on the screens.
import { translator } from "./i18n.js";
import { countOthers, followedMeters, MAX_METERS, peopleOf, queue } from "./store.js";
import { skipOldAlerts } from "./meter.js";
import { cleanName, fail, json, sha256 } from "./util.js";

export const MAX_PEOPLE = 6; // the manager included
const INVITE_DAYS = 3;
const TRIES_PER_DAY = 30; // invitation codes one person can try

// Eight letters and digits, without the ones that look alike (0/O, 1/I). Always with a letter, so it
// can't be taken for an electricity number.
const LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
function inviteCode() {
  let code;
  do code = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => LETTERS[b % 32]).join(""); while (/^\d+$/.test(code));
  return code;
}
const cleanCode = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);

const notice = (title, body, meterId) => ({ notice: true, alert: true, low: true, subject: title, text: `${title}\n\n${body}`, push: { title, body, tag: `apartment:${meterId}`, meter: meterId } });
const nameFor = (meter, t) => meter.name || t("Meter ending {digits}", { digits: meter.account.slice(-4) });

// The statements that take people out: one person, or with null everyone but the manager. What waits
// to be sent to them goes too, and if they followed the same number by themselves before, that comes back.
function takeOut(db, meterId, userId, now) {
  const who = `meter_id = ?1 AND ${userId ? "user_id = ?2" : "user_id <> (SELECT user_id FROM meters WHERE id = ?1)"}`;
  const run = (sql, ...more) => db.prepare(sql).bind(meterId, ...(userId ? [userId] : []), ...more);
  const people = `SELECT user_id FROM meter_people WHERE ${who}`;
  return [
    run(`UPDATE meters SET active = 1, next_read_at = ${userId ? "?3" : "?2"}, status = json_set(status, '$.deductionsToldTo', ${userId ? "?3" : "?2"})
         WHERE id IN (SELECT status ->> '$.own' FROM meter_people WHERE ${who})`, now),
    run(`DELETE FROM outbox WHERE meter_id = ?1 AND user_id IN (${people})`),
    run(`DELETE FROM meter_invites WHERE meter_id = ?1 AND user_id IN (${people})`),
    run(`DELETE FROM meter_people WHERE ${who}`),
  ];
}

// The statements that make someone in the apartment its manager. They may still have a paused row of
// their own for the same number, and there can be only one: what it has from before the apartment's
// first reading is added to the shared history, and the row goes. The time of the last daily report
// moves along with the person, so nobody gets a second one that day.
function handOver(db, meterId, to) {
  const run = (sql) => db.prepare(sql).bind(meterId, to);
  const inIt = "EXISTS (SELECT 1 FROM meter_people WHERE meter_id = ?1 AND user_id = ?2)";
  const own = `(SELECT o.id FROM meters o JOIN meters m ON m.account = o.account AND m.type = o.type WHERE m.id = ?1 AND o.user_id = ?2 AND o.id <> ?1 AND ${inIt})`;
  const report = "(SELECT status ->> '$.lastReportAt' FROM";
  return [
    run(`INSERT OR IGNORE INTO readings (meter_id, t, b, active) SELECT ?1, t, b, active FROM readings
         WHERE meter_id = ${own} AND t < COALESCE((SELECT MIN(t) FROM readings WHERE meter_id = ?1), 9e15)`),
    ...["readings", "meter_people", "meter_invites"].map((table) => run(`DELETE FROM ${table} WHERE meter_id = ${own}`)),
    run(`DELETE FROM meters WHERE id = ${own}`),
    run(`UPDATE meter_people SET status = json_object('lastReportAt', ${report} meters WHERE id = ?1)) WHERE meter_id = ?1 AND user_id = (SELECT user_id FROM meters WHERE id = ?1) AND user_id <> ?2 AND ${inIt}`),
    run(`UPDATE meters SET user_id = ?2, added_at = (SELECT joined_at FROM meter_people WHERE meter_id = ?1 AND user_id = ?2),
         status = json_set(status, '$.lastReportAt', ${report} meter_people WHERE meter_id = ?1 AND user_id = ?2)) WHERE id = ?1 AND ${inIt}`),
    db.prepare("UPDATE meter_people SET status = '{}' WHERE meter_id = ?1 AND user_id = ?2").bind(meterId, to),
  ];
}

const tellManager = (db, meter, to, now) => {
  const t = translator(to.lang), name = nameFor(meter, t);
  return queue(db, to.user_id, meter.id, notice(t("You now manage {name}", { name }), t("You can remove people and change the warning level. Open VoltWise, then Settings, then Apartment."), meter.id), now);
};
const tellGone = (db, meter, who, now) => {
  const t = translator(who.lang), name = nameFor(meter, t), r = notice(t("You're no longer in {name}", { name }), t("You won't see its history or get its alerts any more."), meter.id);
  delete r.push.meter; // nothing to open
  return queue(db, who.user_id, null, r, now);
};

// Stops an apartment for everyone but its manager.
const stopSharing = (db, meter, people, now) => [
  ...people.filter((p) => p.user_id !== meter.user_id).map((p) => tellGone(db, meter, p, now)),
  ...takeOut(db, meter.id, null, now),
  ...["meter_people", "meter_invites", "outbox"].map((table) => db.prepare(`DELETE FROM ${table} WHERE meter_id = ?`).bind(meter.id)),
];

// Everything to do with apartments when a person's account goes. `choices` says what happens to each
// apartment they manage, by its id: "end" stops it for everyone, or the person who takes it over.
// Otherwise whoever has been in it longest does.
export async function leaveAll(db, user, choices, now) {
  const { results: meters } = await db.prepare(
    "SELECT * FROM meters WHERE id IN (SELECT meter_id FROM meter_people WHERE user_id = ?1)",
  ).bind(user.id).all();
  const people = await peopleOf(db, meters.map((m) => m.id));
  const work = [];
  for (const m of meters) {
    const all = people.get(m.id) || [], others = all.filter((p) => p.user_id !== user.id);
    if (m.user_id === user.id) {
      if (!others.length || choices?.[m.id] === "end") { work.push(...stopSharing(db, m, all, now)); continue; }
      const to = others.find((p) => p.user_id === choices?.[m.id]) || others[0];
      work.push(...handOver(db, m.id, to.user_id), tellManager(db, m, to, now));
    }
    work.push(...takeOut(db, m.id, user.id, now));
  }
  return work;
}

// DELETE /meter: stops following one. For someone who joined, that's leaving. The manager of a shared
// one says who takes it over, or "end".
export async function dropMeter(db, user, meter, then) {
  const now = Date.now();
  if (!meter.manager) {
    await db.batch(takeOut(db, meter.id, user.id, now));
    return json({ ok: true });
  }
  if (meter.shared) {
    const all = (await peopleOf(db, [meter.id])).get(meter.id) || [], to = all.find((p) => p.user_id === then && p.user_id !== user.id);
    if (to) return passOn(db, user, meter, to, now, true);
    if (then !== "end") return json({ error: "Choose what happens to the others" }, 400);
    await db.batch(stopSharing(db, meter, all, now));
  }
  await db.batch([
    db.prepare("UPDATE meters SET active = 0 WHERE id = ? AND user_id = ?").bind(meter.id, user.id),
    db.prepare("DELETE FROM meter_invites WHERE meter_id = ?").bind(meter.id),
  ]);
  return json({ ok: true });
}

async function passOn(db, user, meter, to, now, leaving) {
  await db.batch([...handOver(db, meter.id, to.user_id), tellManager(db, meter, to, now), ...(leaving ? takeOut(db, meter.id, user.id, now) : [])]);
  const row = await db.prepare("SELECT status, user_id FROM meters WHERE id = ?").bind(meter.id).first();
  if (row?.user_id !== to.user_id) return json({ error: "They aren't in this apartment any more. Reload the page." }, 409);
  // Older bills may have come along with their history. They're not news.
  if (meter.type === "postpaid") await skipOldAlerts(db, { ...meter, status: JSON.parse(row.status) }, now);
  return json({ ok: true });
}

// The routes about a meter the person follows. `meter.manager` says whether they manage it.
export async function apartment(route, db, user, meter, body) {
  const now = Date.now();
  if (route === "POST /invites") return invite(db, user, meter, body, now);
  if (route === "DELETE /invites") {
    const { meta } = await db.prepare("DELETE FROM meter_invites WHERE id = ? AND meter_id = ? AND (user_id = ? OR ?)").bind(String(body.invite ?? ""), meter.id, user.id, meter.manager ? 1 : 0).run();
    return meta.changes ? json({ ok: true }) : json({ error: "This invitation is already gone. Reload the page." }, 404);
  }
  // Only the manager from here on.
  if (!meter.manager) return onlyManager();
  const them = ((await peopleOf(db, [meter.id])).get(meter.id) || []).find((p) => p.user_id === body.person && p.user_id !== user.id);
  if (!them) return json({ error: "They aren't in this apartment any more. Reload the page." }, 404);
  if (route === "PUT /manager") return passOn(db, user, meter, them, now, false);
  await db.batch([...takeOut(db, meter.id, them.user_id, now), tellGone(db, meter, them, now)]);
  return json({ ok: true });
}
export const onlyManager = () => json({ error: "Only the manager can do this" }, 403);

// Makes an invitation. The code is in this answer only; what's stored can't be turned back into it.
async function invite(db, user, meter, body, now) {
  const mine = meter.people?.find((p) => p.you)?.name ?? cleanName(body.name);
  if (!mine) return json({ error: "Enter your name, so the others know who you are" }, 400);
  const called = meter.name ?? cleanName(body.apartment);
  if (!called) return meter.manager ? json({ error: "Give the apartment a name" }, 400) : onlyManager();
  const code = inviteCode(), until = now + INVITE_DAYS * 24 * 3600e3;
  const [, , , saved] = await db.batch([
    db.prepare("DELETE FROM meter_invites WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT OR IGNORE INTO meter_people (meter_id, user_id, name, joined_at) SELECT id, ?2, ?3, ?4 FROM meters WHERE id = ?1 AND user_id = ?2 AND active = 1").bind(meter.id, user.id, mine, now),
    db.prepare("UPDATE meters SET name = ? WHERE id = ? AND user_id = ? AND name IS NULL").bind(called, meter.id, user.id),
    // Not more of them than there's room for. Checked again here that the person is still in it.
    db.prepare(
      `INSERT INTO meter_invites (id, code_hash, meter_id, user_id, expires_at) SELECT ?1, ?2, ?3, ?4, ?5
       WHERE EXISTS (SELECT 1 FROM meter_people WHERE meter_id = ?3 AND user_id = ?4)
         AND (SELECT COUNT(*) FROM meter_people WHERE meter_id = ?3) + (SELECT COUNT(*) FROM meter_invites WHERE meter_id = ?3) < ?6`,
    ).bind(crypto.randomUUID(), await sha256(code), meter.id, user.id, until, MAX_PEOPLE),
  ]);
  if (!saved.meta.changes) return fail(409, "Up to {n} people can share an apartment, invitations included.", { n: MAX_PEOPLE });
  return json({ code, until });
}

// POST /join {code} shows an invitation, PUT /join {code, name} accepts it.
export async function join(env, user, method, body) {
  const db = env.DB, now = Date.now(), day = now - 24 * 3600e3;
  if (method !== "POST" && method !== "PUT") return json({ error: "Not found" }, 404);
  const counted = await db.prepare("INSERT INTO lookups (user_id, t, kind) SELECT ?1, ?2, 'code' WHERE (SELECT COUNT(*) FROM lookups WHERE user_id = ?1 AND t > ?3 AND kind = 'code') < ?4").bind(user.id, now, day, TRIES_PER_DAY).run();
  if (!counted.meta.changes) return json({ error: "Too many codes tried today. Try again tomorrow." }, 429);

  const hash = await sha256(cleanCode(body.code));
  const gone = () => json({ error: "This invitation has expired or was already used. Ask for a new one.", expired: true }, 404);
  const meter = await db.prepare("SELECT m.*, i.user_id AS inviter FROM meter_invites i JOIN meters m ON m.id = i.meter_id WHERE i.code_hash = ? AND i.expires_at > ? AND m.active = 1").bind(hash, now).first();
  if (!meter) return gone();
  const people = (await peopleOf(db, [meter.id])).get(meter.id) || [];
  const find = (id) => people.find((p) => p.user_id === id);
  if (find(user.id)) return json({ already: true, meter: meter.id, name: meter.name });
  if (method === "POST") {
    const own = await db.prepare("SELECT 1 FROM meters WHERE user_id = ? AND account = ? AND type = ? AND active = 1").bind(user.id, meter.account, meter.type).first();
    return json({ name: meter.name, from: find(meter.inviter)?.name ?? null, manager: find(meter.user_id)?.name ?? null, own: Boolean(own) });
  }

  const name = cleanName(body.name);
  if (!name) return json({ error: "Enter your name, so the others know who you are" }, 400);
  const own = "o.user_id = ?2 AND o.account = m.account AND o.type = m.type AND o.active = 1";
  const ownShared = `EXISTS (SELECT 1 FROM meters o WHERE ${own} AND (SELECT COUNT(*) FROM meter_people WHERE meter_id = o.id) > 1)`;
  // All in one transaction: the invitation is still good, there's room, and it's used up.
  const [added] = await db.batch([
    db.prepare(
      `INSERT INTO meter_people (meter_id, user_id, name, joined_at, status)
       SELECT m.id, ?2, ?3, ?4, json_object('own', (SELECT o.id FROM meters o WHERE ${own}))
       FROM meter_invites i JOIN meters m ON m.id = i.meter_id
       WHERE i.code_hash = ?1 AND i.expires_at > ?4 AND m.active = 1 AND EXISTS (SELECT 1 FROM users WHERE id = ?2)
         AND (SELECT COUNT(*) FROM meter_people WHERE meter_id = m.id) < ?5 AND ${countOthers("?2", "m.account")} < ?6 AND NOT ${ownShared}
       ON CONFLICT DO NOTHING`,
    ).bind(hash, user.id, name, now, MAX_PEOPLE, MAX_METERS),
    db.prepare("DELETE FROM meter_invites WHERE meter_id IN (SELECT status ->> '$.own' FROM meter_people WHERE meter_id = ?1 AND user_id = ?2)").bind(meter.id, user.id),
    db.prepare("UPDATE meters SET active = 0 WHERE id IN (SELECT status ->> '$.own' FROM meter_people WHERE meter_id = ?1 AND user_id = ?2)").bind(meter.id, user.id),
    db.prepare("DELETE FROM meter_invites WHERE code_hash = ?1 AND EXISTS (SELECT 1 FROM meter_people WHERE meter_id = ?2 AND user_id = ?3)").bind(hash, meter.id, user.id),
  ]);
  if (!added.meta.changes) {
    if (people.length >= MAX_PEOPLE) return fail(409, "Up to {n} people can share an apartment, invitations included.", { n: MAX_PEOPLE });
    const mine = await followedMeters(db, user.id), same = mine.find((m) => m.account === meter.account);
    if (same?.shared) return json({ error: "You already share this meter with other people. Leave that apartment first." }, 409);
    return mine.length - (same ? 1 : 0) >= MAX_METERS ? fail(409, "You can follow up to {n} meters. Remove one first.", { n: MAX_METERS }) : gone();
  }
  // Everyone hears about it, so nobody can slip in unseen.
  await db.batch(people.map((p) => {
    const t = translator(p.lang), home = nameFor(meter, t);
    return queue(db, p.user_id, meter.id, notice(t("{person} joined {name}", { person: name, name: home }), t("They can now see its history and get its alerts. To see who's there, open VoltWise, then Settings, then Apartment."), meter.id), now);
  }));
  return json({ ok: true, meter: meter.id });
}
