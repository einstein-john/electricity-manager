import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { start } from "./helpers.js";

const OPEN = { vars: { SIGNUP: "open" } };
const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });
const FCM = "https://fcm.googleapis.com/fcm/send/";

// Stands in for a phone's browser: its keys, and reading a message the way RFC 8291 says.
function phone(url) {
  const ecdh = createECDH("prime256v1");
  const pub = ecdh.generateKeys(), auth = randomBytes(16);
  const read = ({ body }) => {
    const salt = body.subarray(0, 16), len = body[20], theirs = body.subarray(21, 21 + len), data = body.subarray(21 + len);
    const secret = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), pub, theirs]), 32));
    const key = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: aes128gcm\0", 16));
    const iv = Buffer.from(hkdfSync("sha256", secret, salt, "Content-Encoding: nonce\0", 12));
    const d = createDecipheriv("aes-128-gcm", key, iv).setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
    assert.equal(plain.at(-1), 2);
    return JSON.parse(plain.subarray(0, -1));
  };
  return { endpoint: url, p256dh: pub.toString("base64url"), auth: auth.toString("base64url"), read };
}
const turnOn = (w, session, { read, ...body }) => w.call("PUT", "/app/push", { session, body });
const person = async (w, email, account, balance) => {
  w.net.balances[account] = balance;
  const session = await w.signIn(email);
  assert.equal((await w.call("PUT", "/app/meter", { session, body: { account, mine: true } })).status, 200);
  return session;
};
const dueNow = (w) => w.db.prepare("UPDATE meters SET next_read_at = 0").run();

run("turning it on sends a signed, encrypted first notification", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  const { pushKey } = await w.call("GET", "/app/data", { session: s });
  const p = phone("https://web.push.apple.com/abc");
  assert.deepEqual((({ on, amounts }) => ({ on, amounts }))(await turnOn(w, s, p)), { on: true, amounts: false });
  const [m] = w.net.pushes;
  assert.equal(p.read(m).title, "Notifications are on");
  assert.equal(m.headers["content-encoding"], "aes128gcm");
  assert.ok(Number(m.headers.ttl) > 0);
  const [, jwt, k] = m.headers.authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.equal(k, pushKey); // the key the browser subscribed with
  const [head, claims, sig] = jwt.split(".");
  const raw = Buffer.from(k, "base64url");
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
  const c = JSON.parse(Buffer.from(claims, "base64url"));
  assert.deepEqual([c.aud, c.sub], ["https://web.push.apple.com", "https://app.example.com"]);
  assert.ok(c.exp > Date.now() / 1000 && c.exp <= Date.now() / 1000 + 86400);
  // Apple wants the same token reused.
  await turnOn(w, s, p);
  assert.equal(w.net.pushes[1].headers.authorization, m.headers.authorization);
});

run("a low balance reaches only that person's devices, once, on top of the email", OPEN, async (w) => {
  const a = await person(w, "a@example.com", "00777777", 500), b = await person(w, "b@example.com", "00888888", 900);
  const [a1, a2, b1] = ["a1", "a2", "b1"].map((n) => phone(FCM + n));
  for (const [s, p] of [[a, a1], [a, a2], [b, b1]]) assert.equal((await turnOn(w, s, p)).status, 200);
  await w.call("POST", "/app/push", { session: a, body: { endpoint: a2.endpoint, amounts: true } });
  w.net.pushes.length = 0; w.net.emails.length = 0;
  w.net.balances["00777777"] = 390;
  await dueNow(w);
  await w.tick("2027-01-04T17:00:00Z");
  await w.tick("2027-01-04T18:00:00Z"); // still low: no repeat
  assert.deepEqual(w.net.pushes.map((m) => m.url).sort(), [a1.endpoint, a2.endpoint]);
  const got = (p) => p.read(w.net.pushes.find((m) => m.url === p.endpoint));
  assert.doesNotMatch(JSON.stringify(got(a1)), /\d/); // no amounts and no electricity number
  assert.match(got(a2).body, /390\.00 TL left/);
  assert.doesNotMatch(JSON.stringify(got(a2)), /777777/);
  assert.equal(w.net.emails.length, 1);
  assert.deepEqual(w.net.emails[0].to, ["a@example.com"]);
});

run("a device that's gone is forgotten, and a push failure doesn't stop the email", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  const [gone, broken] = [phone(FCM + "gone"), phone(FCM + "broken")];
  await turnOn(w, s, gone); await turnOn(w, s, broken);
  Object.assign(w.net.pushStatus, { [gone.endpoint]: 410, [broken.endpoint]: 500 });
  w.net.emails.length = 0;
  w.net.balances["00777777"] = 390;
  await dueNow(w);
  await w.tick("2027-01-04T17:00:00Z");
  assert.equal(w.net.emails.length, 1);
  assert.deepEqual((await w.db.prepare("SELECT endpoint FROM push_devices").all()).results.map((r) => r.endpoint), [broken.endpoint]);
});

run("alerts still go out if the devices table is missing", OPEN, async (w) => {
  await person(w, "a@example.com", "00777777", 500);
  await w.db.prepare("DROP TABLE push_devices").run();
  w.net.emails.length = 0;
  w.net.balances["00777777"] = 390;
  await dueNow(w);
  await w.tick("2027-01-04T17:00:00Z");
  assert.equal(w.net.emails.length, 1);
});

run("the owner's routine and hand-sent reports don't notify, alerts do", { kv: { account: "00123456", status: { lastOk: true, lastLow: false } } }, async (w) => {
  w.net.balances["00123456"] = 300;
  const s = await w.signIn("owner@example.com");
  const p = phone(FCM + "o");
  await turnOn(w, s, p);
  w.net.pushes.length = 0;
  await w.tick("2027-01-05T07:00:00Z"); // 09:00 local: the daily report
  await w.call("POST", "/app/report", { session: s });
  assert.deepEqual([w.net.telegram.length, w.net.pushes.length], [2, 0]);
  w.net.balances["00123456"] = 150;
  await w.tick("2027-01-05T10:00:00Z"); // next read, 12:00 local
  assert.deepEqual([w.net.telegram.length, w.net.pushes.length], [3, 1]); // low and taken off: one notification
});

run("a postpaid bill notifies without the amount", OPEN, async (w) => {
  w.net.bills["00999999"] = { amount: "100" };
  const s = await w.signIn("a@example.com");
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00999999", mine: true } });
  const p = phone(FCM + "p");
  await turnOn(w, s, p);
  w.net.pushes.length = 0;
  w.net.bills["00999999"] = { amount: "350" };
  await dueNow(w);
  await w.tick(new Date(Date.now() + 3600e3).toISOString());
  assert.equal(w.net.pushes.length, 1);
  const m = p.read(w.net.pushes[0]);
  assert.equal(m.title, "New bill");
  assert.doesNotMatch(JSON.stringify(m), /\d/);
});

run("signing out, turning off or being someone else's stops a device", OPEN, async (w) => {
  const a = await w.signIn("a@example.com"), b = await w.signIn("b@example.com");
  const p = phone(FCM + "shared");
  const on = async (session) => (await w.call("POST", "/app/push", { session, body: { endpoint: p.endpoint } })).on;
  await turnOn(w, a, p);
  assert.deepEqual([await on(a), await on(b)], [true, false]);
  await w.call("DELETE", "/app/push", { session: b, body: { endpoint: p.endpoint } }); // not theirs
  assert.equal(await on(a), true);
  await turnOn(w, b, p); // b takes over the browser
  assert.deepEqual([await on(a), await on(b)], [false, true]);
  await w.call("DELETE", "/app/push", { session: b, body: { endpoint: p.endpoint } });
  assert.equal(await on(b), false);
  await turnOn(w, a, p);
  await w.call("POST", "/app/logout", { session: a });
  assert.equal((await w.db.prepare("SELECT COUNT(*) AS n FROM push_devices").first()).n, 0);
});

run("only real push services, and at most five devices", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  for (const url of ["http://fcm.googleapis.com/x", "https://example.com/x", "https://fcm.googleapis.com.example.com/x", "https://evilpush.apple.com/x", "nope"]) assert.equal((await turnOn(w, s, phone(url))).status, 400);
  assert.equal((await turnOn(w, s, { ...phone(FCM + "x"), p256dh: "AAAA" })).status, 400);
  assert.equal((await w.call("PUT", "/app/push", { body: {} })).status, 401);
  assert.equal(w.net.pushes.length, 0);
  assert.equal((await turnOn(w, s, phone(`https://wns2-par02p.notify.windows.com/w/?token=${"BQYAAAB%2b".repeat(60)}%3d%3d`))).status, 200); // Edge on Windows
  await w.db.prepare("DELETE FROM push_devices").run();
  for (let i = 0; i < 6; i++) await turnOn(w, s, phone(FCM + i));
  const { results } = await w.db.prepare("SELECT endpoint FROM push_devices ORDER BY endpoint").all();
  assert.deepEqual(results.map((r) => r.endpoint), [1, 2, 3, 4, 5].map((i) => FCM + i));
  w.net.pushStatus[FCM + "bad"] = 403;
  assert.equal((await turnOn(w, s, phone(FCM + "bad"))).status, 502); // a first notification that fails means it stays off
  assert.equal((await w.call("POST", "/app/push", { session: s, body: { endpoint: FCM + "bad" } })).on, false);
  assert.equal((await w.db.prepare("SELECT COUNT(*) AS n FROM push_devices").first()).n, 5); // and pushes nobody out
});

run("signing out while a device is being turned on leaves it off", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  w.net.onPush = () => w.db.prepare("DELETE FROM sessions").run();
  assert.equal((await turnOn(w, s, phone(FCM + "late"))).status, 401);
  assert.equal((await w.db.prepare("SELECT COUNT(*) AS n FROM push_devices").first()).n, 0);
});

run("money taken off overnight is told once, in the morning, on devices only", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  await w.db.prepare("UPDATE readings SET t = ?").bind(Date.parse("2027-01-03T19:00:00Z")).run();
  await w.db.prepare("UPDATE meters SET status = json_set(status, '$.deductionsToldTo', ?)").bind(Date.parse("2027-01-03T19:00:00Z")).run();
  const [plain, amounts] = [phone(FCM + "plain"), phone(FCM + "amounts")];
  await turnOn(w, s, plain); await turnOn(w, s, { ...amounts, amounts: true });
  w.net.pushes.length = 0; w.net.emails.length = 0;
  const at = async (iso, balance) => { w.net.balances["00777777"] = balance; await dueNow(w); await w.tick(iso); return w.net.pushes.length; };
  const last = (p) => p.read(w.net.pushes.filter((m) => m.url === p.endpoint).at(-1));
  assert.equal(await at("2027-01-04T01:00:00Z", 487.5), 0); // 03:00 local: they're asleep
  w.net.pushStatus = { [plain.endpoint]: 500, [amounts.endpoint]: 500 };
  assert.equal(await at("2027-01-04T07:00:00Z", 487.5), 2); // 09:00, but the push services are down
  w.net.pushStatus = {};
  assert.equal(await at("2027-01-04T10:00:00Z", 487.5), 4); // so again at 12:00
  assert.equal(last(plain).title, "Kıb-Tek took money off your balance");
  assert.doesNotMatch(JSON.stringify(last(plain)), /\d/);
  assert.equal(last(amounts).body, "12.50 TL taken off. 487.50 TL left.");
  assert.equal(await at("2027-01-04T13:00:00Z", 487.5), 4); // told already
  assert.equal(await at("2027-01-04T16:00:00Z", 900), 4); // a top-up isn't a deduction
  assert.equal(await at("2027-01-04T20:00:00Z", 880), 4); // 22:00: waits for the morning
  await w.db.prepare("UPDATE users SET lang = 'tr'").run();
  assert.equal(await at("2027-01-05T07:00:00Z", 870), 6);
  assert.equal(last(amounts).body, "30,00 TL kesildi. 870,00 TL kaldı.");
  assert.equal(w.net.emails.length, 0);
});

run("a low balance and the deduction behind it make one notification", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  await w.db.prepare("UPDATE readings SET t = ?").bind(Date.parse("2027-01-03T19:00:00Z")).run();
  await w.db.prepare("UPDATE meters SET status = json_remove(status, '$.deductionsToldTo')").run(); // from before this existed
  const p = phone(FCM + "p");
  const plain = phone(FCM + "plain");
  await turnOn(w, s, { ...p, amounts: true }); await turnOn(w, s, plain);
  w.net.pushes.length = 0;
  w.net.balances["00777777"] = 390;
  for (const h of ["01", "07"]) { await dueNow(w); await w.tick(`2027-01-04T${h}:00:00Z`); }
  assert.equal(w.net.pushes.length, 2); // one for each device
  const got = (d) => d.read(w.net.pushes.find((m) => m.url === d.endpoint)).body;
  assert.equal(got(plain), "Kıb-Tek took money off your balance. Time to top up. Tap to see your balance.");
  assert.match(got(p), /^110\.00 TL taken off\. 390\.00 TL left/);
});

run("with several meters a notification names its meter and opens it, and doesn't replace another's", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  w.net.balances["00888888"] = 500;
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00888888", mine: true, name: "Mum's flat" } });
  const p = phone(FCM + "a1");
  await turnOn(w, s, p);
  Object.assign(w.net.balances, { "00777777": 100, "00888888": 100 });
  await w.db.prepare("UPDATE readings SET t = ?").bind(Date.parse("2026-12-29T13:00:00Z")).run(); // or the days left depend on today's date
  await dueNow(w);
  w.net.pushes.length = 0;
  await w.tick("2027-01-04T17:00:00Z");
  await w.tick("2027-01-04T17:05:00Z");
  const { meters } = await w.call("GET", "/app/data", { session: s });
  const got = w.net.pushes.map(p.read).sort((a, b) => a.title.localeCompare(b.title));
  assert.deepEqual(got.map((m) => m.title), ["Meter ending 7777: About a day of electricity left", "Mum's flat: About a day of electricity left"]);
  assert.deepEqual(got.map((m) => m.meter), meters.map((m) => m.id));
  assert.equal(new Set(got.map((m) => m.tag)).size, 2);
});
