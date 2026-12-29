import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";

const H = 3600e3;
const recent = (h) => Math.floor(Date.now() / H) * H - h * H;
const ownerKv = () => ({
  account: "00123456",
  history: [{ t: recent(3), b: 380 }, { t: recent(2), b: 370 }],
  status: { lastOk: true, lastLow: false },
  corrections: { payments: [{ time: "2026-01-01T10:00:00Z", paid: 500, cleared: 100, note: "x" }], chargeAt: [] },
});
const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });

run("nothing works without the service token", {}, async (w) => {
  for (const p of ["/app/data", "/history", "/nope"]) assert.equal((await w.call("GET", p, { token: "wrong" })).status, 403);
  assert.equal((await w.call("GET", "/app/data")).status, 401); // right token, no session
  assert.equal((await w.call("GET", "/app/data", { session: "made-up" })).status, 401);
});

run("the owner's existing meter, history and corrections move to their login", { kv: ownerKv() }, async (w) => {
  const s = await w.signIn("OWNER@example.com ");
  const d = await w.call("GET", "/app/data", { session: s });
  assert.equal(d.user.owner, true);
  assert.equal(d.account, "00123456");
  assert.deepEqual(d.readings.map((r) => r.balance), [380, 370]);
  assert.equal(d.corrections.payments[0].paid, 500);
  assert.equal(d.lowBalanceTl, 200);
  assert.equal(d.channels.telegram, true);
  // The maintenance endpoints still see the same meter, and KV is untouched.
  assert.equal((await w.call("GET", "/history")).readings.length, 2);
  assert.equal(await w.ns.get("account"), "00123456");
});

run("the meter keeps being read when OWNER_EMAIL is only set later", { kv: ownerKv(), vars: { OWNER_EMAIL: "" } }, async (w) => {
  w.net.balances["00123456"] = 360;
  await w.tick(recent(0));
  assert.equal((await w.call("GET", "/history")).latest.balance, 360);
  assert.equal((await w.db.prepare("SELECT email FROM users WHERE is_owner = 1").first()).email, null);
});

run("invite only: strangers get no email but the same answer", { kv: ownerKv() }, async (w) => {
  const r = await w.askLink("stranger@example.com");
  assert.equal(r.status, 200);
  assert.match(r.id, /^[0-9a-f]{64}$/);
  assert.equal(w.net.emails.length, 0);
});

run("a link works once, and not after it expires", { vars: { SIGNUP: "open" } }, async (w) => {
  await w.askLink("a@example.com");
  const token = w.lastLink();
  assert.ok(w.net.emails[0].text.includes("https://app.example.com/signin#"));
  assert.deepEqual(w.net.emails[0].to, ["a@example.com"]);
  assert.ok((await w.call("POST", "/app/verify", { body: { token } })).session);
  assert.equal((await w.call("POST", "/app/verify", { body: { token } })).status, 401);
  await w.askLink("a@example.com");
  await w.db.prepare("UPDATE logins SET expires_at = 1").run();
  assert.equal((await w.call("POST", "/app/verify", { body: { token: w.lastLink() } })).status, 401);
});

run("the code works too, but only for five tries", { vars: { SIGNUP: "open" } }, async (w) => {
  const { id } = await w.askLink("a@example.com");
  const code = w.lastCode(), wrong = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await w.call("POST", "/app/verify", { body: { id, code: wrong } })).expired, i === 4);
  assert.equal((await w.call("POST", "/app/verify", { body: { id, code } })).status, 401);
  const again = await w.askLink("a@example.com");
  const good = w.lastCode();
  assert.ok((await w.call("POST", "/app/verify", { body: { id: again.id, code: `${good.slice(0, 3)} ${good.slice(3)}` } })).session);
  assert.equal((await w.call("POST", "/app/verify", { body: { token: w.lastLink() } })).status, 401); // the link is used up as well
});

run("sign-in emails are limited per address and per visitor", { vars: { SIGNUP: "open" } }, async (w) => {
  const all = await Promise.all(Array.from({ length: 8 }, () => w.askLink("a@example.com", "2.2.2.2")));
  assert.equal(all.filter((r) => r.status === 200).length, 5);
  assert.equal(w.net.emails.length, 5);
  for (let i = 0; i < 10; i++) assert.equal((await w.askLink(`b${i}@example.com`, "2.2.2.2")).status, 200);
  assert.equal((await w.askLink("c@example.com", "2.2.2.2")).status, 429);
  assert.equal((await w.askLink("not an email")).status, 400);
});

run("a flood of new sign-ups can't use up the emails people with an account need", { kv: ownerKv(), vars: { SIGNUP: "open" } }, async (w) => {
  await w.signIn("known@example.com");
  let sent = 0;
  for (let i = 0; i < 45; i++) if ((await w.askLink(`new${i}@example.com`, `3.3.3.${i}`)).status === 200) sent++;
  assert.equal(sent, 40);
  assert.equal((await w.askLink("known@example.com")).status, 200);
  assert.equal((await w.askLink("owner@example.com")).status, 200);
});

run("a failed email is reported, not hidden", { vars: { SIGNUP: "open" } }, async (w) => {
  w.net.emailStatus = 403;
  assert.equal((await w.askLink("a@example.com")).status, 502);
});

run("people set their own number and never see each other's data", { kv: ownerKv(), vars: { SIGNUP: "open" } }, async (w) => {
  Object.assign(w.net.balances, { "00123456": 360, "00777777": 150.5, "00888888": 900 });
  const [a, b] = [await w.signIn("a@example.com"), await w.signIn("b@example.com")];
  assert.equal((await w.call("GET", "/app/data", { session: a })).account, null);
  const put = (session, account, mine = true) => w.call("PUT", "/app/meter", { session, body: { account, mine } });
  assert.equal((await put(a, "00777777", false)).status, 400);
  assert.equal((await put(a, "abc")).status, 400);
  assert.equal((await put(a, "00777777")).status, 200);
  assert.equal((await put(b, "00888888")).status, 200);
  const [da, dbb] = [await w.call("GET", "/app/data", { session: a }), await w.call("GET", "/app/data", { session: b })];
  assert.deepEqual([da.account, da.latest.balance, da.lowBalanceTl], ["00777777", 150.5, 400]);
  assert.deepEqual([dbb.account, dbb.latest.balance], ["00888888", 900]);
  assert.deepEqual(da.corrections, { payments: [], chargeAt: [] });
  assert.equal(da.channels.telegram, false);
  assert.equal(da.user.owner, false);
  assert.equal((await w.call("GET", "/app/members", { session: a })).status, 404); // owner only
  // a's own limit and report don't touch anyone else
  assert.equal((await w.call("PUT", "/app/limit", { session: a, body: { limit: 100 } })).status, 200);
  assert.equal((await w.call("GET", "/app/data", { session: b })).lowBalanceTl, 400);
  const mails = w.net.emails.length;
  assert.deepEqual((await w.call("POST", "/app/report", { session: a })).sent, ["email"]);
  assert.deepEqual(w.net.emails[mails].to, ["a@example.com"]);
  assert.equal(w.net.telegram.length, 0);
  assert.equal((await w.call("POST", "/app/report", { session: a })).status, 429); // cooldown
});

run("a wrong number isn't saved, and only a few can be tried a day", { vars: { SIGNUP: "open" } }, async (w) => {
  const s = await w.signIn("a@example.com");
  w.net.balances["00777777"] = 50;
  const put = (account) => w.call("PUT", "/app/meter", { session: s, body: { account, mine: true } });
  for (let i = 0; i < 4; i++) assert.equal((await put(`0000000${i}`)).status, 422);
  assert.equal((await w.call("GET", "/app/data", { session: s })).account, null);
  assert.equal((await put("00777777")).status, 200);
  assert.equal((await put("00777778")).status, 429);
});

run("adding back a removed number brings its history back", { vars: { SIGNUP: "open" } }, async (w) => {
  Object.assign(w.net.balances, { "00777777": 50, "00888888": 60 });
  const s = await w.signIn("a@example.com");
  const put = (account) => w.call("PUT", "/app/meter", { session: s, body: { account, mine: true } });
  const { meter } = await put("00777777");
  assert.equal((await w.call("DELETE", "/app/meter", { session: s, body: { meter } })).status, 200);
  assert.equal((await w.call("GET", "/app/data", { session: s })).account, null);
  await put("00777777");
  const d = await w.call("GET", "/app/data", { session: s });
  assert.equal(d.account, "00777777");
  assert.deepEqual(d.readings.map((r) => r.balance), [50, 50]);
});

run("signing out ends the session", { vars: { SIGNUP: "open" } }, async (w) => {
  const s = await w.signIn("a@example.com");
  await w.call("POST", "/app/logout", { session: s });
  assert.equal((await w.call("GET", "/app/data", { session: s })).status, 401);
});

run("the owner invites people, and removing one signs them out and stops their meter", { kv: ownerKv() }, async (w) => {
  Object.assign(w.net.balances, { "00123456": 360, "00777777": 500 });
  const o = await w.signIn("owner@example.com");
  assert.deepEqual((await w.call("PUT", "/app/members", { session: o, body: { email: "Friend@example.com" } })).members, [{ email: "friend@example.com", joined: false }]);
  const f = await w.signIn("friend@example.com");
  await w.call("PUT", "/app/meter", { session: f, body: { account: "00777777", mine: true } });
  assert.deepEqual((await w.call("GET", "/app/members", { session: o })).members, [{ email: "friend@example.com", joined: true }]);
  await w.askLink("friend@example.com");
  const pending = w.lastLink();
  assert.deepEqual((await w.call("DELETE", "/app/members", { session: o, body: { email: "friend@example.com" } })).members, []);
  assert.equal((await w.call("GET", "/app/data", { session: f })).status, 401);
  assert.equal((await w.call("POST", "/app/verify", { body: { token: pending } })).status, 401); // an email sent before removal
  w.net.kib.length = 0;
  await w.tick(recent(-2));
  assert.deepEqual(w.net.kib, ["00123456"]);
});

run("3-hourly readings: the owner's daily 9 AM report, one low alert each, nobody else spammed", { kv: ownerKv(), vars: { SIGNUP: "open" } }, async (w) => {
  Object.assign(w.net.balances, { "00123456": 300, "00777777": 500 });
  const s = await w.signIn("a@example.com");
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00777777", mine: true } });
  await w.db.prepare("UPDATE meters SET next_read_at = 0").run();
  w.net.emails.length = 0; w.net.kib.length = 0;
  await w.tick("2027-01-04T17:00:00Z"); // 19:00 local, no report due
  assert.equal(w.net.kib.length, 2);
  await w.tick("2027-01-04T18:00:00Z"); // 20:00: next read is at 21:00
  assert.equal(w.net.kib.length, 2);
  await w.tick("2027-01-04T19:00:00Z"); // 21:00
  assert.equal(w.net.kib.length, 4);
  assert.equal(w.net.telegram.length, 0);
  w.net.balances["00777777"] = 390; // below Kıb-Tek's 400
  w.net.emailStatus = 500;
  await w.tick("2027-01-04T22:00:00Z"); // midnight: the alert can't be sent...
  w.net.emailStatus = 200;
  await w.tick("2027-01-05T01:00:00Z"); // ...so it's tried at the next read (03:00)
  await w.tick("2027-01-05T04:00:00Z"); // still low: no repeat
  assert.equal(w.net.emails.length, 2);
  assert.match(w.net.emails[1].subject, /Low balance/);
  assert.equal(w.net.telegram.length, 0);
  await w.tick("2027-01-05T07:00:00Z"); // 09:00 local: the owner's daily report
  assert.equal(w.net.telegram.length, 1);
  await w.tick("2027-01-05T10:00:00Z"); // 12:00: not again today
  assert.equal(w.net.telegram.length, 1);
  assert.equal(w.net.emails.length, 2);
});

run("overlapping runs never read a meter twice, and a big group is spread over runs", { kv: ownerKv() }, async (w) => {
  await w.call("GET", "/history"); // creates the owner
  for (let i = 0; i < 9; i++) {
    const acc = `0050000${i}`;
    w.net.balances[acc] = 500;
    await w.db.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, 0)").bind(`u${i}`, `u${i}@example.com`).run();
    await w.db.prepare("INSERT INTO meters (id, user_id, account) VALUES (?, ?, ?)").bind(`m${i}`, `u${i}`, acc).run();
  }
  w.net.balances["00123456"] = 300;
  await w.db.prepare("UPDATE meters SET next_read_at = 5 WHERE account = '00123456'").run(); // waiting the shortest
  await w.tick("2027-01-04T17:00:00Z");
  assert.ok(w.net.kib.includes("00123456")); // the owner's meter still goes first
  assert.equal(w.net.kib.length, 4);
  w.net.kib.length = 0;
  await w.db.prepare("UPDATE meters SET next_read_at = 0").run();
  await Promise.all([w.tick("2027-01-04T17:00:00Z"), w.tick("2027-01-04T17:00:00Z")]);
  assert.equal(w.net.kib.length, 8);
  assert.equal(new Set(w.net.kib).size, 8);
});

run("deleting an account removes everything about the person and nothing of anyone else's", { kv: ownerKv(), vars: { SIGNUP: "open", GITHUB_TOKEN: "g", GITHUB_REPO: "x/y" } }, async (w) => {
  Object.assign(w.net.balances, { "00777777": 150, "00888888": 160 });
  const [a, b, phone] = [await w.signIn("a@example.com"), await w.signIn("b@example.com"), await w.signIn("a@example.com")];
  const put = (session, account) => w.call("PUT", "/app/meter", { session, body: { account, mine: true } });
  await put(a, "00777777"); await put(a, "00888888"); await put(b, "00777777"); // one meter kept from before, and one b follows too
  const token = `123456789:${"Ab-_".repeat(8)}xyz`;
  w.net.bots[token] = { name: "my_volt_bot", updates: [] };
  await w.call("PUT", "/app/telegram", { session: a, body: { token } });
  await w.call("POST", "/app/feedback", { session: a, body: { kind: "bug", title: "Broken thing" } });
  const user = (await w.db.prepare("SELECT id FROM users WHERE email = 'a@example.com'").first()).id;
  await w.db.prepare("INSERT INTO push_devices (endpoint, user_id, session_hash, p256dh, auth, seen_at) VALUES ('https://x', ?, 'h', 'k', 'k', 1)").bind(user).run();
  const meters = (await w.db.prepare("SELECT id FROM meters WHERE user_id = ?").bind(user).all()).results.map((m) => m.id);
  assert.equal(meters.length, 2);
  await w.askLink("a@example.com");
  const pending = w.lastLink();

  assert.equal((await w.call("DELETE", "/app/account")).status, 401);
  assert.equal((await w.call("DELETE", "/app/account", { session: a })).status, 200);

  // Looks through every table, so one that's added later and forgotten in deleteUser is found here
  // as soon as this test puts something in it.
  const { results: tables } = await w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all();
  assert.ok(tables.length >= 10);
  for (const { name } of tables) {
    const rows = JSON.stringify((await w.db.prepare(`SELECT * FROM "${name}"`).all()).results);
    for (const mine of [user, "a@example.com", "my_volt_bot", "00888888", ...meters]) assert.ok(!rows.includes(mine), `${name} still has ${mine}`);
  }
  for (const session of [a, phone]) assert.equal((await w.call("GET", "/app/data", { session })).status, 401);
  assert.equal((await w.call("POST", "/app/verify", { body: { token: pending } })).status, 401);
  const other = await w.call("GET", "/app/data", { session: b });
  assert.deepEqual([other.account, other.readings.length], ["00777777", 1]);
  assert.equal((await w.db.prepare("SELECT COUNT(*) AS n FROM feedback").first()).n, 1); // still counts towards the daily limit

  const again = await w.call("GET", "/app/data", { session: await w.signIn("a@example.com") });
  assert.equal(again.account, null); // signing up again starts empty
});

run("the owner's account can't be deleted", { kv: ownerKv() }, async (w) => {
  const o = await w.signIn("owner@example.com");
  assert.equal((await w.call("DELETE", "/app/account", { session: o })).status, 400);
  assert.equal((await w.call("GET", "/app/data", { session: o })).readings.length, 2);
});

run("an account deleted while Kıb-Tek or Telegram is answering leaves nothing behind", { vars: { SIGNUP: "open" } }, async (w) => {
  w.net.balances["00777777"] = 500;
  const count = async (t) => (await w.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n;
  const del = (session) => w.call("DELETE", "/app/account", { session });
  // A reading under way
  const s = await w.signIn("a@example.com");
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00777777", mine: true } });
  await w.db.prepare("UPDATE meters SET next_read_at = 0").run();
  w.net.onKib = () => { w.net.onKib = null; return del(s); };
  await w.tick("2027-01-04T17:00:00Z");
  assert.deepEqual([await count("meters"), await count("readings")], [0, 0]);
  // A number being added
  const s2 = await w.signIn("a@example.com");
  w.net.onKib = () => { w.net.onKib = null; return del(s2); };
  assert.equal((await w.call("PUT", "/app/meter", { session: s2, body: { account: "00777777", mine: true } })).status, 401);
  assert.deepEqual([await count("meters"), await count("readings")], [0, 0]);
  // A bot being connected
  const s3 = await w.signIn("a@example.com");
  const token = `123456789:${"Ab-_".repeat(8)}xyz`;
  w.net.bots[token] = { name: "my_volt_bot", updates: [] };
  w.net.onUpdates = () => { w.net.onUpdates = null; return del(s3); };
  await w.call("PUT", "/app/telegram", { session: s3, body: { token } });
  assert.equal(await count("telegram_bots"), 0);
});
