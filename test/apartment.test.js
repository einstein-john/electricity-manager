import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { dropMeter, leaveAll } from "../src/apartment.js";
import { readDue } from "../src/meter.js";
import { deleteUser, followedMeters } from "../src/store.js";
import { start } from "./helpers.js";

const run = (name, fn, vars = {}) => test(name, async () => { const w = await start({ vars: { SIGNUP: "open", ...vars } }); try { await fn(w); } finally { await w.stop(); } });
const NUMBER = "00777777";
const add = (w, session, account, more = {}) => w.call("PUT", "/app/meter", { session, body: { account, mine: true, ...more } });
const data = (w, session, meter) => w.call("GET", `/app/data${meter ? `?meter=${meter}` : ""}`, { session });
const names = (d, id = d.meter) => d.meters.find((m) => m.id === id).people.map((p) => p.name);
const count = async (w, table, where = "1") => (await w.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first()).n;
const dueNow = (w) => w.db.prepare("UPDATE meters SET next_read_at = 0").run();
const quiet = async (w) => { await w.db.prepare("DELETE FROM outbox").run(); w.net.emails.length = 0; };
const subjects = (w) => w.net.emails.map((e) => `${e.to[0].split("@")[0]}: ${e.subject}`).sort();
const wait = async (fn) => { for (let i = 0; i < 60 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 50)); };
// Tomorrow at this time: the day is never one with enough history for a days-left warning.
const at = (time) => `${new Date(Date.now() + 24 * 3600e3).toISOString().slice(0, 10)}T${time}:00.000Z`;
// One cron run, and a moment for it to finish.
const tick = async (w, iso, emails = 0) => { await w.tick(iso); await wait(() => w.net.emails.length >= emails); };

const invite = async (w, session, meter, more = {}) => w.call("POST", "/app/invites", { session, body: { meter, name: "Ayse", apartment: "Home", ...more } });
const join = async (w, by, session, meter, name) => {
  const { code } = await invite(w, by, meter);
  const r = await w.call("PUT", "/app/join", { session, body: { code, name } });
  assert.equal(r.status, 200, r.error);
  return r;
};
// Ayse shares her meter with the others named, who join in that order.
async function home(w, ...who) {
  w.net.balances[NUMBER] = 500;
  const s = { ayse: await w.signIn("ayse@example.com") };
  const meter = (await add(w, s.ayse, NUMBER)).meter;
  for (const n of who) { s[n] = await w.signIn(`${n}@example.com`); await join(w, s.ayse, s[n], meter, n[0].toUpperCase() + n.slice(1)); }
  await quiet(w);
  return { ...s, meter };
}

run("sharing: an invitation works once, and both then see the same meter", async (w) => {
  w.net.balances[NUMBER] = 500;
  const a = await w.signIn("ayse@example.com"), b = await w.signIn("can@example.com"), c = await w.signIn("deniz@example.com");
  const { meter } = await add(w, a, NUMBER);
  assert.equal((await w.call("POST", "/app/invites", { session: a, body: { meter } })).status, 400); // no name yet
  assert.equal((await w.call("POST", "/app/invites", { session: a, body: { meter, name: "Ayse" } })).status, 400); // nor one for the apartment
  const { code } = await invite(w, a, meter);
  assert.match(code, /^[2-9A-HJ-NP-Z]{8}$/);
  assert.ok(!(await w.db.prepare("SELECT * FROM meter_invites").first()).code_hash.includes(code));
  assert.equal((await data(w, a)).invites.length, 1);

  const typed = `${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`;
  assert.deepEqual((({ status, name, from, manager, own }) => ({ status, name, from, manager, own }))(await w.call("POST", "/app/join", { session: b, body: { code: typed } })), { status: 200, name: "Home", from: "Ayse", manager: "Ayse", own: false });
  assert.equal((await data(w, b)).account, null); // looking isn't joining
  assert.equal((await w.call("PUT", "/app/join", { session: b, body: { code: typed } })).status, 400); // no name
  const [x, y] = await Promise.all([b, c].map((session) => w.call("PUT", "/app/join", { session, body: { code, name: "Can" } })));
  assert.deepEqual([x.status, y.status].sort(), [200, 404]); // two at once: only one gets in
  const winner = x.status === 200 ? b : c;
  const d = await data(w, winner), mine = await data(w, a);
  assert.deepEqual([d.meter, d.account, d.latest.balance, d.readings.length], [meter, NUMBER, 500, mine.readings.length]);
  assert.deepEqual(names(d), ["Ayse", "Can"]);
  assert.equal(d.invites.length, 0);
  // Only the manager sees emails.
  assert.ok(!JSON.stringify(d.meters).includes("ayse@"));
  assert.match(mine.meters[0].people[1].email, /^(can|deniz)@example\.com$/);
  assert.equal((await w.call("POST", "/app/join", { session: a, body: { code } })).status, 404);
});

run("anyone in it can invite, and everyone hears when someone joins", async (w) => {
  const h = await home(w, "can");
  const d = await w.signIn("deniz@example.com");
  await w.call("PUT", "/app/lang", { session: h.can, body: { lang: "tr" } });
  await quiet(w);
  await join(w, h.can, d, h.meter, "Deniz");
  w.net.emails.length = 0;
  await tick(w, Date.now() + 1000, 2);
  assert.deepEqual(subjects(w), ["ayse: Deniz joined Home", "can: Home: Deniz katıldı"]);
  await tick(w, Date.now() + 3600e3); // and once only
  assert.equal(w.net.emails.length, 2);
  assert.equal(await count(w, "outbox"), 0);
});

run("only the manager removes people, renames, sets the level or hands over", async (w) => {
  const h = await home(w, "can", "deniz");
  const other = await w.signIn("eve@example.com");
  const people = (await data(w, h.ayse)).meters[0].people, [ayse, can, deniz] = people.map((p) => p.id);
  const tries = [["PATCH", "/app/meter", { name: "X" }], ["PUT", "/app/limit", { limit: 1 }], ["DELETE", "/app/people", { person: deniz }], ["PUT", "/app/manager", { person: can }]];
  for (const [m, p, body] of tries) {
    assert.equal((await w.call(m, p, { session: h.can, body: { meter: h.meter, ...body } })).status, 403, p);
    assert.equal((await w.call(m, p, { session: other, body: { meter: h.meter, ...body } })).status, 404, p);
  }
  assert.equal((await w.call("POST", "/app/invites", { session: other, body: { meter: h.meter, name: "Eve" } })).status, 404);
  assert.equal((await add(w, h.can, NUMBER, { name: "Mine" })).meter, h.meter); // nor by adding the number
  assert.equal((await data(w, h.ayse)).meters[0].name, "Home");
  assert.equal((await w.call("DELETE", "/app/people", { session: h.ayse, body: { meter: h.meter, person: ayse } })).status, 404); // not themselves

  // An invitation can be cancelled by who made it, or the manager.
  await invite(w, h.can, h.meter);
  const { invites } = await data(w, h.deniz);
  assert.deepEqual([invites[0].by, invites[0].canCancel], ["Can", false]);
  const cancel = (session) => w.call("DELETE", "/app/invites", { session, body: { meter: h.meter, invite: invites[0].id } });
  assert.equal((await cancel(h.deniz)).status, 404);
  assert.equal((await cancel(h.ayse)).status, 200);

  // Removed: out at once, with the invitations they made, and told so. The history stays.
  const { code } = await invite(w, h.deniz, h.meter);
  assert.equal((await w.call("DELETE", "/app/people", { session: h.ayse, body: { meter: h.meter, person: deniz } })).status, 200);
  assert.equal((await data(w, h.deniz)).account, null);
  assert.equal((await w.call("POST", "/app/join", { session: h.deniz, body: { code } })).status, 404);
  assert.deepEqual(names(await data(w, h.ayse)), ["Ayse", "Can"]);
  w.net.emails.length = 0;
  await tick(w, Date.now() + 1000, 1);
  assert.deepEqual(subjects(w), ["deniz: You're no longer in Home"]);
});

run("an alert reaches everyone once, each in their own language and way", async (w) => {
  const h = await home(w, "can", "deniz");
  await w.call("PUT", "/app/lang", { session: h.deniz, body: { lang: "tr" } });
  w.net.balances[NUMBER] = 100;
  await dueNow(w);
  await tick(w, at("17:00"), 3);
  assert.deepEqual(subjects(w), ["ayse: Home: ⚠️ Low balance: 100.00 TL on electricity", "can: Home: ⚠️ Low balance: 100.00 TL on electricity", "deniz: Home: ⚠️ Düşük bakiye: elektrikte 100,00 TL kaldı"]);
  await dueNow(w);
  await tick(w, at("18:00")); await tick(w, at("18:05"));
  assert.equal(w.net.emails.length, 3);
  const st = (await data(w, h.can)).status;
  assert.equal(st.lastLowAlertAt, at("17:00"));
  assert.ok(!("others" in st));
});

run("when sending fails, the alert is tried again and still comes once", async (w) => {
  const h = await home(w, "can");
  w.net.balances[NUMBER] = 100;
  w.net.emailStatus = 500;
  await dueNow(w);
  await tick(w, at("17:00"), 2);
  await dueNow(w); // the manager's is still due at the next reading; Can's waits in the outbox
  await tick(w, at("17:10"), 3);
  await wait(async () => (await count(w, "outbox")) === 1);
  assert.equal(await count(w, "outbox"), 1);
  w.net.emailStatus = 200; w.net.emails.length = 0;
  await dueNow(w);
  await tick(w, at("17:20"), 2);
  await dueNow(w);
  await tick(w, at("17:40"));
  assert.deepEqual(subjects(w).map((s) => s.split(":")[0]), ["ayse", "can"]);
  // Someone who has left gets nothing, also not what was already waiting.
  await w.db.prepare("UPDATE meters SET status = '{}'").run();
  w.net.emailStatus = 500;
  await dueNow(w);
  await tick(w, at("18:00"), 4);
  await wait(async () => (await count(w, "outbox")) === 1);
  assert.equal((await w.call("DELETE", "/app/meter", { session: h.can, body: { meter: h.meter } })).status, 200);
  assert.equal(await count(w, "outbox"), 0);
});

run("six people and four due meters stay within the requests one run may make", async (w) => {
  const h = await home(w, "b", "c", "d", "e", "f");
  assert.equal((await invite(w, h.ayse, h.meter)).status, 409); // full
  for (const n of ["g", "i", "j"]) { w.net.balances[`0070${n.charCodeAt(0)}`] = 500; await add(w, await w.signIn(`${n}@example.com`), `0070${n.charCodeAt(0)}`); }
  await quiet(w);
  for (const k in w.net.balances) w.net.balances[k] = 10;
  await dueNow(w);
  await tick(w, at("17:00"), 4);
  assert.equal(w.net.emails.length, 4); // the four managers; nothing left for more
  for (const [m, n] of [["05", 7], ["10", 9]]) { await dueNow(w); w.net.kib.length = 0; await tick(w, at(`17:${m}`), n); assert.ok(w.net.kib.length <= 2, m); }
  assert.equal(w.net.emails.length, 9);
  assert.equal(new Set(subjects(w)).size, 9);
});

run("a new bill is told to everyone once", async (w) => {
  w.net.bills["00999999"] = { amount: 0 };
  const a = await w.signIn("ayse@example.com"), b = await w.signIn("can@example.com");
  const { meter } = await add(w, a, "00999999");
  await join(w, a, b, meter, "Can");
  await quiet(w);
  w.net.bills["00999999"] = { amount: 750 };
  await dueNow(w);
  await tick(w, at("10:00"), 2);
  await dueNow(w);
  await tick(w, at("11:00"));
  assert.deepEqual(subjects(w).map((x) => x.replace(/: [^:]*: 750.*/, "")), ["ayse: Home", "can: Home"]);
  assert.equal((await data(w, b)).status.lastAlertAt, at("10:00"));
});

run("money taken off is told to everyone's devices once", async (w) => {
  const h = await home(w, "can", "deniz");
  for (const n of ["ayse", "can"]) {
    const keys = { p256dh: createECDH("prime256v1").generateKeys("base64url"), auth: randomBytes(16).toString("base64url") };
    assert.equal((await w.call("PUT", "/app/push", { session: h[n], body: { endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, ...keys } })).status, 200);
  }
  w.net.pushes.length = 0;
  w.net.balances[NUMBER] = 460;
  const got = () => w.net.pushes.map((p) => p.url.split("/").at(-1)).sort();
  await dueNow(w);
  await w.tick(at("01:00")); // not at night
  await wait(async () => (await count(w, "readings")) === 2);
  assert.deepEqual(got(), []);
  for (const t of ["10:00", "10:05", "13:00"]) { await dueNow(w); await w.tick(at(t)); await wait(() => got().length === 2); }
  await wait(async () => !(await count(w, "outbox")));
  assert.deepEqual(got(), ["ayse", "can"]);
  assert.equal(w.net.emails.length, 0);
});

run("a report sent by hand goes to who asked, and each waits only for their own", async (w) => {
  const h = await home(w, "can");
  assert.equal((await w.call("POST", "/app/report", { session: h.can, body: { meter: h.meter } })).status, 200);
  assert.deepEqual(w.net.emails.map((e) => e.to[0]), ["can@example.com"]);
  assert.equal((await w.call("POST", "/app/report", { session: h.can, body: { meter: h.meter } })).status, 429);
  assert.equal((await data(w, h.ayse)).status.lastSent, undefined);
  assert.equal((await w.call("POST", "/app/report", { session: h.ayse, body: { meter: h.meter } })).status, 200);
});

run("someone who followed the number alone gets their own back when they leave", async (w) => {
  w.net.balances[NUMBER] = 500;
  const c = await w.signIn("can@example.com");
  const own = (await add(w, c, NUMBER, { name: "Mine" })).meter;
  const h = await home(w);
  const { code } = await invite(w, h.ayse, h.meter);
  assert.equal((await w.call("POST", "/app/join", { session: c, body: { code } })).own, true);
  await w.call("PUT", "/app/join", { session: c, body: { code, name: "Can" } });
  assert.deepEqual((await data(w, c)).meters.map((m) => m.id), [h.meter]);
  await w.call("DELETE", "/app/meter", { session: c, body: { meter: h.meter } });
  assert.deepEqual((await data(w, c)).meters.map((m) => [m.id, m.name]), [[own, "Mine"]]);
  // While they share their own with others, they can't also join another one for the same number.
  const d = await w.signIn("deniz@example.com");
  await join(w, c, d, own, "Deniz");
  const again = await invite(w, h.ayse, h.meter);
  assert.equal((await w.call("PUT", "/app/join", { session: c, body: { code: again.code, name: "Can" } })).status, 409);
});

run("handing over: the new manager manages, and their older readings join the history", async (w) => {
  w.net.balances[NUMBER] = 500;
  const c = await w.signIn("can@example.com");
  const own = (await add(w, c, NUMBER)).meter;
  await w.db.prepare("INSERT INTO readings (meter_id, t, b, active) VALUES (?, ?, 640, 1)").bind(own, Date.now() - 5 * 24 * 3600e3).run();
  const h = await home(w);
  await join(w, h.ayse, c, h.meter, "Can");
  const can = (await data(w, h.ayse)).meters[0].people[1].id;
  assert.equal((await w.call("PUT", "/app/manager", { session: h.ayse, body: { meter: h.meter, person: can } })).status, 200);
  const d = await data(w, c);
  assert.deepEqual([d.meters.length, d.meters[0].manager, d.readings[0].balance], [1, true, 640]);
  assert.equal(await count(w, "meters"), 1);
  assert.equal((await w.call("PUT", "/app/limit", { session: h.ayse, body: { meter: h.meter, limit: 5 } })).status, 403);
  assert.equal((await w.call("PUT", "/app/limit", { session: c, body: { meter: h.meter, limit: 5 } })).status, 200);
  assert.deepEqual(names(await data(w, h.ayse)), ["Can", "Ayse"]);
});

run("a manager who stops following says what happens to the others", async (w) => {
  const h = await home(w, "can", "deniz");
  const drop = (then) => w.call("DELETE", "/app/meter", { session: h.ayse, body: { meter: h.meter, then } });
  assert.equal((await drop()).status, 400);
  const deniz = (await data(w, h.ayse)).meters[0].people[2].id;
  assert.equal((await drop(deniz)).status, 200);
  assert.equal((await data(w, h.ayse)).account, null);
  assert.deepEqual(names(await data(w, h.can)), ["Deniz", "Can"]);
  assert.equal((await w.call("DELETE", "/app/meter", { session: h.deniz, body: { meter: h.meter, then: "end" } })).status, 200);
  assert.equal((await data(w, h.can)).account, null);
  for (const t of ["meter_people", "meter_invites"]) assert.equal(await count(w, t), 0);
  // Adding the number again brings the history back, for them alone.
  assert.equal((await add(w, h.deniz, NUMBER)).meter, h.meter);
  assert.equal((await data(w, h.deniz)).meters[0].shared, false);
});

run("deleting an account: the apartment goes to someone else, or for everyone", async (w) => {
  const h = await home(w, "can", "deniz");
  const people = (await data(w, h.ayse)).meters[0].people;
  // Someone who only joined: just they are gone.
  await invite(w, h.deniz, h.meter);
  assert.equal((await w.call("DELETE", "/app/account", { session: h.deniz, body: {} })).status, 200);
  assert.deepEqual(names(await data(w, h.ayse)), ["Ayse", "Can"]);
  assert.equal(await count(w, "meter_invites"), 0);
  // The manager, saying nothing: whoever has been there longest.
  assert.equal((await w.call("DELETE", "/app/account", { session: h.ayse, body: {} })).status, 200);
  const d = await data(w, h.can);
  assert.deepEqual([names(d), d.meters[0].manager, d.latest.balance], [["Can"], true, 500]);
  for (const t of ["meters", "meter_people", "meter_invites", "outbox", "lookups"]) assert.equal(await count(w, t, `user_id IN ('${people[0].id}', '${people[2].id}')`), 0, t);
  // For everyone.
  const e = await w.signIn("eve@example.com");
  await join(w, h.can, e, h.meter, "Eve");
  assert.equal((await w.call("DELETE", "/app/account", { session: h.can, body: { shared: { [h.meter]: "end" } } })).status, 200);
  assert.equal((await data(w, e)).account, null);
  for (const t of ["meters", "readings", "meter_people"]) assert.equal(await count(w, t), 0, t);
  w.net.emails.length = 0;
  await tick(w, Date.now() + 1000, 1);
  assert.deepEqual(subjects(w), ["eve: You're no longer in Home"]);
});

run("an apartment counts as one of the five, and codes can't be guessed at", async (w) => {
  const h = await home(w);
  const c = await w.signIn("can@example.com");
  for (let i = 0; i < 5; i++) { w.net.balances[`0070000${i}`] = 500; await add(w, c, `0070000${i}`); }
  const { code } = await invite(w, h.ayse, h.meter);
  assert.equal((await w.call("PUT", "/app/join", { session: c, body: { code, name: "Can" } })).status, 409);
  const mine = (await data(w, c)).meters[0].id;
  await w.call("DELETE", "/app/meter", { session: c, body: { meter: mine } });
  assert.equal((await w.call("PUT", "/app/join", { session: c, body: { code, name: "Can" } })).status, 200);
  await w.db.prepare("DELETE FROM lookups").run();
  assert.equal((await add(w, c, "00700000")).status, 409);
  await Promise.all(Array.from({ length: 30 }, () => w.call("POST", "/app/join", { session: c, body: { code: "AAAA2222" } })));
  assert.equal((await w.call("POST", "/app/join", { session: c, body: { code: "AAAA2222" } })).status, 429);
  // An invitation runs out.
  const late = await invite(w, h.ayse, h.meter), d = await w.signIn("deniz@example.com");
  await w.db.prepare("UPDATE meter_invites SET expires_at = 1").run();
  assert.equal((await w.call("PUT", "/app/join", { session: d, body: { code: late.code, name: "Deniz" } })).status, 404);
});

run("someone in an apartment can't join another for the same number", async (w) => {
  const h = await home(w, "can");
  const e = await w.signIn("eve@example.com"), other = (await add(w, e, NUMBER)).meter;
  const { code } = await invite(w, e, other);
  for (const session of [h.can, h.ayse]) assert.equal((await w.call("PUT", "/app/join", { session, body: { code, name: "X" } })).status, 409);
  assert.equal(await count(w, "meter_invites"), 1); // still good for someone else
});

run("someone leaving just as they're made manager: it goes to the next person, or nothing happens", async (w) => {
  const h = await home(w, "can", "deniz");
  const user = await w.db.prepare("SELECT * FROM users WHERE email = 'ayse@example.com'").first();
  const can = await w.db.prepare("SELECT p.* FROM meter_people p JOIN users u ON u.id = p.user_id WHERE u.email = 'can@example.com'").first();
  // The real database, except that Can leaves right before the first change is made.
  const late = () => {
    let left = false;
    return { prepare: (sql) => w.db.prepare(sql), batch: async (all) => {
      if (!left) { left = true; await w.db.prepare("DELETE FROM meter_people WHERE user_id = ?").bind(can.user_id).run(); }
      return w.db.batch(all);
    } };
  };
  const meter = (await followedMeters(w.db, user.id))[0];
  const r = await dropMeter(late(), user, meter, can.user_id);
  assert.equal(r.status, 409);
  assert.deepEqual(names(await data(w, h.ayse)), ["Ayse", "Deniz"]); // still there, and still the manager
  assert.equal((await data(w, h.ayse)).meters[0].manager, true);

  await w.db.prepare("INSERT INTO meter_people (meter_id, user_id, name, joined_at) VALUES (?, ?, 'Can', ?)").bind(can.meter_id, can.user_id, can.joined_at).run();
  const db = late();
  await leaveAll(db, user, { [h.meter]: can.user_id }, (first) => deleteUser(db, user, first));
  const d = await data(w, h.deniz);
  assert.equal(d.latest.balance, 500);
  assert.deepEqual([names(d), d.meters[0].manager], [["Deniz"], true]);
  assert.equal(await count(w, "users", "email = 'ayse@example.com'"), 0);
});

run("handing over while the meter is being read sends nothing to who left", async (w) => {
  const h = await home(w, "can");
  const can = (await data(w, h.ayse)).meters[0].people[1].id;
  w.net.balances[NUMBER] = 100;
  let status;
  w.net.onKib = async () => { w.net.onKib = null; status = (await w.call("DELETE", "/app/meter", { session: h.ayse, body: { meter: h.meter, then: can } })).status; };
  await dueNow(w);
  await tick(w, at("17:00"));
  await wait(() => status);
  assert.equal(status, 200);
  await wait(async () => !(await count(w, "meters", `next_read_at <> ${Date.parse(at("17:00"))}`)));
  // The note that Can manages it now was written today, so by then it's too old to send.
  await tick(w, at("17:05"), 1);
  assert.equal(subjects(w).length, 1);
  assert.match(subjects(w)[0], /^can: .*Low balance/);
});

run("a message someone leaves behind isn't sent, even if a run has just picked it up", async (w) => {
  const h = await home(w, "can");
  const [ayse, can] = (await data(w, h.ayse)).meters[0].people.map((p) => p.id);
  const now = Date.now(), real = globalThis.fetch, sent = [];
  for (const id of [ayse, can]) await w.db.prepare("INSERT INTO outbox (id, user_id, meter_id, message, next_at, expires_at) VALUES (?1, ?1, ?2, ?3, 0, ?4)").bind(id, h.meter, JSON.stringify({ notice: true, subject: "Hi", text: "Hi" }), now + 3600e3).run();
  // The real database, except that Can leaves right after the messages were picked up.
  let left = false;
  const DB = { prepare: (sql) => w.db.prepare(sql), batch: async (all) => {
    const r = await w.db.batch(all);
    if (!left) { left = true; await w.call("DELETE", "/app/meter", { session: h.can, body: { meter: h.meter } }); }
    return r;
  } };
  await w.db.prepare("UPDATE meters SET next_read_at = ?").bind(now + 3600e3).run();
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body).to[0]); return Response.json({}); };
  try { await readDue({ DB, RESEND_API_KEY: "re_test", EMAIL_FROM: "VoltWise <login@example.com>", TIMEZONE: "Europe/Athens" }, now); } finally { globalThis.fetch = real; }
  assert.deepEqual(sent, ["ayse@example.com"]);
});

run("a manager nobody joined can delete their account, and so can one whose people all left", async (w) => {
  const h = await home(w, "can");
  await w.call("DELETE", "/app/meter", { session: h.can, body: { meter: h.meter } });
  const e = await w.signIn("eve@example.com"), other = (await add(w, e, NUMBER)).meter;
  await invite(w, e, other);
  for (const session of [h.ayse, e]) assert.equal((await w.call("DELETE", "/app/account", { session })).status, 200);
  for (const table of ["meters", "readings", "meter_people", "meter_invites", "outbox"]) assert.equal(await count(w, table), 0, table);
  assert.equal(await count(w, "users", "email <> 'can@example.com' AND is_owner = 0"), 0);
});

run("someone removed while their report is being read doesn't get it", async (w) => {
  const h = await home(w, "can");
  const can = (await data(w, h.ayse)).meters[0].people[1].id;
  w.net.onKib = async () => { w.net.onKib = null; await w.call("DELETE", "/app/people", { session: h.ayse, body: { meter: h.meter, person: can } }); };
  const r = await w.call("POST", "/app/report", { session: h.can, body: { meter: h.meter } });
  assert.deepEqual([r.status, r.balance], [404, undefined]);
  assert.equal(w.net.emails.length, 0);
});

run("waiting messages follow a change of type and of manager", async (w) => {
  const h = await home(w, "can", "deniz");
  const [, can, deniz] = (await data(w, h.ayse)).meters[0].people.map((p) => p.id);
  const wait1 = (id, meter) => w.db.prepare("INSERT INTO outbox (id, user_id, meter_id, message, next_at, expires_at) VALUES (?1, ?1, ?2, ?3, 0, ?4)")
    .bind(id, meter, JSON.stringify({ alert: true, mark: "lastAlertAt", subject: "Hi", text: "Hi", push: { title: "Hi", body: "Hi", meter } }), Date.now() + 3600e3).run();
  await wait1(can, h.meter); await wait1(deniz, h.meter);
  w.net.bills[NUMBER] = { amount: "0" }; delete w.net.balances[NUMBER];
  const meter = (await add(w, h.ayse, NUMBER, { type: "postpaid" })).meter;
  assert.notEqual(meter, h.meter);
  const { results } = await w.db.prepare("SELECT meter_id, message ->> '$.push.meter' AS opens FROM outbox").all();
  assert.deepEqual(results.map((r) => [r.meter_id, r.opens]), [[meter, meter], [meter, meter]]);
  await w.call("DELETE", "/app/meter", { session: h.deniz, body: { meter } });
  assert.equal(await count(w, "outbox"), 1);
  // Can manages it by the time the message goes out: Settings still shows that it was sent.
  await w.call("PUT", "/app/manager", { session: h.ayse, body: { meter, person: can } });
  await tick(w, Date.now() + 1000, 1);
  await wait(async () => (await data(w, h.can)).status.lastAlertAt);
  const s = (await data(w, h.can)).status;
  assert.ok(s.lastAlertAt && s.lastSent);
  assert.ok(!(await data(w, h.ayse)).status.lastSent);
});

run("after a handover each keeps their own wait between reports, and a cleared name doesn't stop inviting", async (w) => {
  const h = await home(w, "can");
  const report = (session) => w.call("POST", "/app/report", { session, body: { meter: h.meter } });
  assert.equal((await report(h.ayse)).status, 200);
  assert.equal((await w.call("PATCH", "/app/meter", { session: h.ayse, body: { meter: h.meter, name: "" } })).status, 200);
  const { code } = await w.call("POST", "/app/invites", { session: h.can, body: { meter: h.meter } });
  assert.equal((await w.call("POST", "/app/join", { session: await w.signIn("eve@example.com"), body: { code } })).name, "Meter ending 7777");
  const can = (await data(w, h.ayse)).meters[0].people[1].id;
  assert.equal((await w.call("PUT", "/app/manager", { session: h.ayse, body: { meter: h.meter, person: can } })).status, 200);
  assert.deepEqual([(await report(h.ayse)).status, (await report(h.can)).status], [429, 200]);
});

run("the owner taking a guest off passes on what they managed", async (w) => {
  const o = await w.signIn("owner@example.com");
  const h = await home(w, "can");
  assert.equal((await w.call("DELETE", "/app/members", { session: o, body: { email: "ayse@example.com" } })).status, 200);
  const d = await data(w, h.can);
  assert.deepEqual([names(d), d.meters[0].manager], [["Can"], true]);
});
