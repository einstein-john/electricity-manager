import test from "node:test";
import assert from "node:assert/strict";
import { fetchAccount, parsePostpaidPage } from "../src/kibtek.js";
import { analysePostpaid, postpaidAlerts } from "../src/postpaid.js";
import { start } from "./helpers.js";

// The page shape matches a real postpaid page, which had no amount; `amount` comes from the code of Kıb-Tek's own page.
const next = (pageProps) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps }, page: "/payment" })}</script>`;
const page = (amount, status = 1) => next({ account: { sAccNo: "00000001", sPrepaid: false, sCounterStatus: status }, ...(amount === undefined ? {} : { amount }), t: "postpaid" });
const DAY = 24 * 3600e3;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const build = (list) => list.map(([d, due, active = true]) => ({ t: T0 + d * DAY, due, active }));

test("parses postpaid pages; a missing or odd amount is unknown, not zero", () => {
  assert.equal(parsePostpaidPage(page("675,50")).due, 675.5);
  assert.equal(parsePostpaidPage(page("0")).due, 0);
  assert.equal(parsePostpaidPage(page()).due, null);
  assert.equal(parsePostpaidPage(page("1.234,56")).due, null);
  assert.equal(parsePostpaidPage(page("10", -1)).active, false);
  assert.ok(parsePostpaidPage(page("10")).fields.includes("account.sCounterStatus"));
});

test("explains wrong type, unknown and restricted accounts", () => {
  assert.throws(() => parsePostpaidPage(next({ sAccNoError: true })), /no postpaid account/);
  assert.throws(() => parsePostpaidPage(next({ bill: "secret" })), (e) => e.message.includes("[sent: bill]") && !e.message.includes("secret"));
  assert.throws(() => parsePostpaidPage(next({ restricted: true })), /closed this account/);
  assert.throws(() => parsePostpaidPage(next({ account: { sAccNo: "1", sPrepaid: true } })), /is prepaid/);
});

test("asks Kıb-Tek's postpaid section, and still rejects another account's page", async () => {
  const urls = [];
  globalThis.fetch = async (u) => { urls.push(String(u)); return new Response(page("10")); };
  assert.equal((await fetchAccount("00000001", { type: "postpaid" })).due, 10);
  assert.match(urls[0], /t=postpaid/);
  await assert.rejects(fetchAccount("00000002", { type: "postpaid", attempts: 1 }), /different account/);
});

test("rises are bills, falls are payments on the oldest bill", () => {
  const h = build([[0, 100], [1, 100], [2, 400], [10, 900], [12, 700]]);
  const a = analysePostpaid(h, T0 + 13 * DAY);
  assert.deepEqual(a.events.map((e) => [e.kind, e.amount]), [["payment", 200], ["bill", 500], ["bill", 300]]);
  assert.deepEqual(a.open.map((b) => b.left), [200, 500]); // the 100 is paid, then 100 of the 300
  assert.equal(a.nextDueBy, T0 + 32 * DAY);
  assert.equal(a.overdue, 0);
  assert.equal(analysePostpaid(h, T0 + 33 * DAY).overdue, 200);
});

test("an amount from before monitoring has no made-up due date", () => {
  const a = analysePostpaid(build([[0, 500]]), T0 + 60 * DAY);
  assert.equal(a.open[0].dueBy, null);
  assert.equal(a.overdue, 0);
  assert.deepEqual(postpaidAlerts(a, T0 + 60 * DAY), []);
});

test("a hidden amount isn't a payment and stops reminders", () => {
  const h = build([[0, 0], [1, 300], [2, null]]);
  const a = analysePostpaid(h, T0 + 40 * DAY);
  assert.deepEqual(a.events.map((e) => e.kind), ["bill"]);
  assert.equal(a.due, null);
  assert.equal(a.lastDue, 300);
  assert.deepEqual(postpaidAlerts(a, T0 + 40 * DAY).map((x) => x.kind), ["bill"]);
  // Shown again unchanged: still the same bill.
  assert.equal(analysePostpaid([...h, ...build([[41, 300]])], T0 + 41 * DAY).events.length, 1);
});

test("an unknown meter state isn't a power cut", () => {
  const a = analysePostpaid(build([[0, 10, true], [1, 10, null], [2, 10, true]]), T0 + 3 * DAY);
  assert.deepEqual(a.events, []);
  assert.equal(a.active, true);
});

// The rest runs the whole Worker: a signed-in person with a postpaid account.
const ACC = "00777777";
const run = (name, fn) => test(name, async () => {
  const w = await start({ vars: { SIGNUP: "open" } });
  try {
    w.put = (session, body) => w.call("PUT", "/app/meter", { session, body: { account: ACC, mine: true, ...body } });
    w.data = (session) => w.call("GET", "/app/data", { session });
    // Reads the meter `d` days after it was added.
    const t0 = Math.floor(Date.now() / 3600e3) * 3600e3 + 3600e3;
    w.day = async (d, bill) => { if (bill) w.net.bills[ACC] = bill; await w.tick(t0 + d * DAY); };
    w.rows = async () => (await w.db.prepare("SELECT b, r.active FROM readings r JOIN meters m ON m.id = r.meter_id WHERE m.type = 'postpaid' ORDER BY t").all()).results;
    await fn(w);
  } finally { await w.stop(); }
});

run("prepaid or postpaid is worked out from the number", async (w) => {
  const s = await w.signIn("a@example.com");
  const none = await w.put(s, {});
  assert.equal(none.status, 422); assert.match(none.error, /didn't find an account/);
  w.net.bills[ACC] = {}; // Kıb-Tek shows no amount
  assert.deepEqual([(await w.put(s, {})).type, (await w.data(s)).type], ["postpaid", "postpaid"]);
  // Asking for the wrong type, as an old copy of the page does, finds the right one and changes nothing.
  assert.equal((await w.put(s, { type: "prepaid" })).type, "postpaid");
  const d = await w.data(s);
  assert.deepEqual([d.due, d.lastDue, d.active, d.events], [null, null, true, []]);
  w.net.balances["00888888"] = 50;
  assert.equal((await w.put(s, { account: "00888888", type: "postpaid" })).type, "prepaid");
  assert.equal((await w.db.prepare("SELECT COUNT(*) n FROM lookups").first()).n, 4); // one per try, not per section
});

run("a person can add a postpaid account", async (w) => {
  w.net.bills[ACC] = { amount: "120,50" };
  const s = await w.signIn("a@example.com");
  assert.equal((await w.put(s, { type: "other" })).status, 400);
  assert.equal((await w.put(s, { type: "postpaid" })).status, 200);
  const d = await w.data(s);
  assert.deepEqual([d.type, d.account, d.due, d.active, d.overdue], ["postpaid", ACC, 120.5, true, 0]);
  assert.equal(d.open[0].dueBy, null);
  assert.equal(d.status.alerted, undefined);
  assert.deepEqual((await w.call("POST", "/app/report", { session: s })).sent, ["email"]);
  assert.match(w.net.emails.at(-1).text, /Amount to pay: 120.50 TL/);
});

run("each event is emailed once, failed emails are retried, and unchanged readings aren't stored", async (w) => {
  w.net.bills[ACC] = { amount: "0" };
  const s = await w.signIn("a@example.com");
  await w.put(s, { type: "postpaid" });
  w.net.emails.length = 0;
  const got = () => w.net.emails.length;
  await w.day(0); await w.day(0.5);
  assert.equal(got(), 0); assert.equal((await w.rows()).length, 1);
  w.net.emailStatus = 500; await w.day(1, { amount: "300" }); w.net.emailStatus = 200;
  await w.day(1.5); await w.day(2);
  assert.equal(got(), 2); assert.match(w.net.emails[1].text, /New bill: 300.00 TL/);
  assert.deepEqual(w.net.emails[1].to, ["a@example.com"]);
  await w.day(27); await w.day(28); assert.equal(got(), 3); assert.match(w.net.emails[2].text, /is due by about/);
  await w.day(28.5, {}); await w.day(29, { amount: "300" }); assert.equal(got(), 3); // hidden for a while
  await w.day(32); assert.equal(got(), 4); assert.match(w.net.emails[3].text, /Overdue: 300.00 TL.*675/);
  await w.day(33, { amount: "0" }); assert.equal(got(), 5); assert.match(w.net.emails[4].text, /Payment received/);
  await w.day(34, { amount: "0", status: -1 }); assert.equal(got(), 6); assert.match(w.net.emails[5].text, /no longer active/);
  const d = await w.data(s);
  assert.deepEqual(d.events.map((e) => e.kind), ["cut", "payment", "bill"]);
  assert.ok(d.status.lastAlertAt);
  assert.equal(w.net.telegram.length, 0);
});

run("a rise after years without a change is still a new bill", async (w) => {
  w.net.bills[ACC] = { amount: "0" };
  const s = await w.signIn("a@example.com");
  await w.put(s, { type: "postpaid" });
  w.net.emails.length = 0;
  await w.day(740, { amount: "300" });
  assert.deepEqual((await w.rows()).map((r) => r.b), [0, 300]);
  assert.match(w.net.emails[0].text, /New bill: 300.00 TL/);
  await w.day(1500, { amount: "500" });
  assert.deepEqual((await w.rows()).map((r) => r.b), [300, 500]); // older ones are dropped
});

run("switching types keeps both histories apart, and old bills aren't sent as news", async (w) => {
  w.net.bills[ACC] = { amount: "0" }; w.net.balances[ACC] = 500;
  const s = await w.signIn("a@example.com");
  await w.put(s, { type: "postpaid" });
  await w.db.prepare("UPDATE readings SET t = t - 10000").run();
  await w.put(s, { type: "prepaid" });
  const d = await w.data(s);
  assert.deepEqual([d.type, d.latest.balance, d.readings.length], ["prepaid", 500, 1]);
  w.net.bills[ACC] = { amount: "300" };
  await w.put(s, { type: "postpaid" });
  w.net.emails.length = 0;
  await w.day(0);
  assert.equal(w.net.emails.length, 0);
  assert.deepEqual((await w.data(s)).events.map((e) => e.kind), ["bill"]);
});
