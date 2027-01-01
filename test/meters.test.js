import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";

const run = (name, fn, vars = {}) => test(name, async () => { const w = await start({ vars: { SIGNUP: "open", ...vars } }); try { await fn(w); } finally { await w.stop(); } });
const add = (w, session, account, more = {}) => w.call("PUT", "/app/meter", { session, body: { account, mine: true, ...more } });
const data = (w, session, meter) => w.call("GET", `/app/data${meter ? `?meter=${meter}` : ""}`, { session });
const dueNow = (w) => w.db.prepare("UPDATE meters SET next_read_at = 0").run();

run("one person follows several meters, each with its own amounts, name and warning level", async (w) => {
  Object.assign(w.net.balances, { "00777777": 500, "00888888": 90 });
  w.net.bills["00999999"] = { amount: 50 };
  const s = await w.signIn("a@example.com");
  const a = (await add(w, s, "00777777")).meter;
  const b = (await add(w, s, "00888888", { name: "  Mum's \n flat " })).meter;
  const c = (await add(w, s, "00999999")).meter;
  const d = await data(w, s);
  assert.deepEqual([d.meter, d.account], [a, "00777777"]); // the first one, unless asked otherwise
  const alone = { manager: true, shared: false, people: [] };
  assert.deepEqual(d.meters, [
    { id: a, account: "00777777", type: "prepaid", name: null, amount: 500, low: false, ...alone },
    { id: b, account: "00888888", type: "prepaid", name: "Mum's flat", amount: 90, low: true, ...alone },
    { id: c, account: "00999999", type: "postpaid", name: null, amount: 50, low: false, ...alone },
  ]);
  assert.deepEqual((({ meter, account, latest }) => [meter, account, latest.balance])(await data(w, s, b)), [b, "00888888", 90]);
  assert.equal((await data(w, s, c)).due, 50);

  assert.equal((await w.call("PUT", "/app/limit", { session: s, body: { meter: b, limit: 20 } })).status, 200);
  assert.equal((await data(w, s, b)).lowBalanceTl, 20);
  assert.equal((await data(w, s, a)).lowBalanceTl, 400);
  assert.equal((await w.call("PATCH", "/app/meter", { session: s, body: { meter: a, name: "Home" } })).status, 200);
  assert.deepEqual((await data(w, s)).meters.map((m) => m.name), ["Home", "Mum's flat", null]);

  // Adding one that's already there asks Kıb-Tek nothing and keeps its place.
  const asked = w.net.kib.length;
  assert.equal((await add(w, s, "00777777")).meter, a);
  assert.equal(w.net.kib.length, asked);
  assert.deepEqual((await data(w, s)).meters.map((m) => m.name), ["Home", "Mum's flat", null]);
});

run("nobody can see or change someone else's meter by its id", async (w) => {
  Object.assign(w.net.balances, { "00777777": 500, "00888888": 90 });
  const [a, b] = [await w.signIn("a@example.com"), await w.signIn("b@example.com")];
  const mine = (await add(w, a, "00777777")).meter, theirs = (await add(w, b, "00888888")).meter;
  assert.equal((await data(w, a, theirs)).meter, mine);
  for (const [method, path] of [["PUT", "/app/limit"], ["POST", "/app/report"], ["PATCH", "/app/meter"], ["DELETE", "/app/meter"]]) {
    assert.equal((await w.call(method, path, { session: a, body: { meter: theirs, limit: 1, name: "x" } })).status, 404);
  }
  assert.equal((await w.call("DELETE", "/app/meter", { session: a, body: {} })).status, 400);
  const d = await data(w, b);
  assert.deepEqual([d.meters.length, d.meters[0].name, d.lowBalanceTl], [1, null, 400]);
});

run("five at most; removing one makes room and stops it being read", async (w) => {
  const s = await w.signIn("a@example.com");
  const ids = [];
  for (let i = 0; i < 6; i++) w.net.balances[`0070000${i}`] = 500;
  for (let i = 0; i < 5; i++) ids.push((await add(w, s, `0070000${i}`)).meter);
  await w.db.prepare("DELETE FROM lookups").run();
  assert.equal((await add(w, s, "00700005")).status, 409);
  assert.equal((await w.call("DELETE", "/app/meter", { session: s, body: { meter: ids[0] } })).status, 200);
  assert.equal((await add(w, s, "00700005")).status, 200);
  assert.deepEqual((await data(w, s, ids[0])).meters.map((m) => m.account), ["00700001", "00700002", "00700003", "00700004", "00700005"]);
  // Two at once can't get past the limit either.
  await w.db.prepare("UPDATE meters SET active = 0 WHERE account IN ('00700001')").run();
  await Promise.all([add(w, s, "00700000"), add(w, s, "00700001")]);
  assert.equal((await data(w, s)).meters.length, 5);
});

run("each run reads one meter per person, and all of them get their turn", async (w) => {
  Object.assign(w.net.balances, { "00777777": 500, "00888888": 500, "00999999": 500, "00555555": 500 });
  const a = await w.signIn("a@example.com"), b = await w.signIn("b@example.com");
  for (const n of ["00777777", "00888888", "00999999"]) await add(w, a, n);
  await add(w, b, "00555555");
  await dueNow(w);
  w.net.kib.length = 0;
  await w.tick("2027-01-04T17:00:00Z");
  assert.equal(w.net.kib.length, 2);
  assert.ok(w.net.kib.includes("00555555"));
  await w.tick("2027-01-04T17:05:00Z");
  await w.tick("2027-01-04T17:10:00Z");
  await w.tick("2027-01-04T17:15:00Z");
  assert.deepEqual([...w.net.kib].sort(), ["00555555", "00777777", "00888888", "00999999"]);
});

run("messages say which meter they're about, but only when there are several", async (w) => {
  Object.assign(w.net.balances, { "00777777": 300, "00888888": 300 });
  const s = await w.signIn("a@example.com");
  const a = (await add(w, s, "00777777", { name: "Home" })).meter;
  await w.call("POST", "/app/report", { session: s });
  assert.match(w.net.emails.at(-1).subject, /^⚠️ Low balance/);
  const b = (await add(w, s, "00888888")).meter;
  await w.call("POST", "/app/report", { session: s, body: { meter: b } });
  assert.match(w.net.emails.at(-1).subject, /^Meter ending 8888: ⚠️ Low balance/);
  await w.db.prepare("UPDATE meters SET status = '{}'").run(); // past the wait between reports
  await w.call("POST", "/app/report", { session: s, body: { meter: a } });
  assert.match(w.net.emails.at(-1).subject, /^Home: ⚠️ Low balance/);
  assert.match(w.net.emails.at(-1).text, /^Home\n⚠️ Electricity report/);
});

run("the maintenance endpoints take any of the owner's meters", async (w) => {
  Object.assign(w.net.balances, { "00777777": 500, "00888888": 90, "00999999": 10 });
  const o = await w.signIn("owner@example.com"), other = await w.signIn("b@example.com");
  await add(w, o, "00777777"); await add(w, o, "00888888"); await add(w, other, "00999999");
  assert.equal((await w.call("GET", "/account")).accountNumber, "00777777");
  assert.equal((await w.call("GET", "/history?account=00888888")).latest.balance, 90);
  assert.equal((await w.call("GET", "/history?account=00999999")).status, 404);
});

run("in Turkish, a message names its meter in Turkish", async (w) => {
  Object.assign(w.net.balances, { "00777777": 300, "00888888": 300 });
  const s = await w.signIn("a@example.com");
  await add(w, s, "00777777"); await add(w, s, "00888888");
  await w.call("PUT", "/app/lang", { session: s, body: { lang: "tr" } });
  await w.call("POST", "/app/report", { session: s });
  assert.match(w.net.emails.at(-1).subject, /^Sonu 7777 olan sayaç: ⚠️ Düşük bakiye/);
});
