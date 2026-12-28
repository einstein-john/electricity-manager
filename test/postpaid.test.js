import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { fetchAccount, parsePostpaidPage } from "../src/kibtek.js";
import { addReading, analysePostpaid, postpaidAlerts } from "../src/postpaid.js";

// The page shape is taken from the code of Kıb-Tek's own payment page, not from a real postpaid account.
const next = (pageProps) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps }, page: "/payment" })}</script>`;
const page = (amount, status = 1) => next({ account: { sAccNo: "00000001", sPrepaid: false, sCounterStatus: status }, ...(amount === undefined ? {} : { amount }), t: "postpaid" });
const DAY = 24 * 3600e3;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const build = (list) => list.reduce((h, [d, due, active = true]) => addReading(h, { due, active }, T0 + d * DAY), []);

test("parses postpaid pages; a missing or odd amount is unknown, not zero", () => {
  assert.equal(parsePostpaidPage(page("675,50")).due, 675.5);
  assert.equal(parsePostpaidPage(page("0")).due, 0);
  assert.equal(parsePostpaidPage(page()).due, null);
  assert.equal(parsePostpaidPage(page("1.234,56")).due, null);
  assert.equal(parsePostpaidPage(page("10", -1)).active, false);
  assert.ok(parsePostpaidPage(page("10")).fields.includes("account.sCounterStatus"));
});

test("explains wrong type, unknown and restricted accounts", () => {
  assert.throws(() => parsePostpaidPage(next({ sAccNoError: true })), /no postpaid account.*ACCOUNT_TYPE/);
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

test("rises are bills, falls are payments on the oldest bill, unchanged readings aren't stored", () => {
  const h = build([[0, 100], [1, 100], [2, 400], [10, 900], [12, 700]]);
  assert.equal(h.length, 4);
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
  assert.equal(analysePostpaid(addReading(h, { due: 300, active: true }, T0 + 41 * DAY), T0 + 41 * DAY).events.length, 1);
});

test("hourly runs alert once per event, retry failed sends, and leave prepaid data alone", async () => {
  const m = new Map([["history", "[1]"], ["status", "{}"], ["account", "00000001"]]);
  const READINGS = { get: async (k, t) => { const v = m.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; }, put: async (k, v) => m.set(k, v) };
  const env = { TIMEZONE: "Europe/Istanbul", TRIGGER_TOKEN: "s", READINGS, ACCOUNT_TYPE: "postpaid", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  let amount = "0", status = 1, down = false;
  const msgs = [];
  globalThis.fetch = async (u, o) => {
    if (!String(u).includes("telegram")) return new Response(page(amount, status));
    if (down) return new Response("no", { status: 500 });
    msgs.push(JSON.parse(o.body)); return new Response("{}");
  };
  const tick = async (d) => { const p = []; await worker.scheduled({ scheduledTime: T0 + d * DAY }, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
  await tick(0); assert.equal(msgs.length, 0);
  amount = "300"; down = true; await tick(1); assert.equal(msgs.length, 0);
  down = false; await tick(1 + 1 / 24); await tick(1 + 2 / 24); assert.equal(msgs.length, 1);
  assert.match(msgs[0].text, /New bill: 300.00 TL/); assert.equal(msgs[0].disable_notification, false);
  await tick(20); assert.equal(msgs.length, 1);
  await tick(27); await tick(27.5); assert.equal(msgs.length, 2); assert.match(msgs[1].text, /due by about 1 Jan/);
  await tick(32); assert.equal(msgs.length, 3); assert.match(msgs[2].text, /Overdue: 300.00 TL.*675/);
  amount = "0"; await tick(33); assert.equal(msgs.length, 4); assert.match(msgs[3].text, /Payment received/); assert.equal(msgs[3].disable_notification, true);
  status = -1; await tick(34); assert.match(msgs[4].text, /no longer active/);
  assert.ok(m.has("postpaid:history:00000001"));
  assert.equal(m.get("history"), "[1]"); assert.equal(m.get("status"), "{}");

  const get = async (path) => (await worker.fetch(new Request(`https://w.dev${path}?token=s`), env)).json();
  const h = await get("/history");
  assert.equal(h.type, "postpaid"); assert.equal(h.due, 0); assert.equal(h.active, false);
  assert.deepEqual(h.events.map((e) => e.kind), ["cut", "payment", "bill"]);
  assert.equal(h.status.alerted, undefined);
  const s = await get("/status");
  assert.equal(s.due, 0); assert.ok(s.fields.includes("amount"));
});

test("a rise after years without a change is still a new bill", () => {
  const h = addReading(build([[0, 0]]), { due: 300, active: true }, T0 + 731 * DAY);
  const a = analysePostpaid(h, T0 + 731 * DAY);
  assert.deepEqual(a.events.map((e) => e.kind), ["bill"]);
  assert.notEqual(a.open[0].dueBy, null);
});

const setup = (account) => {
  const m = new Map([["account", account]]);
  const READINGS = { get: async (k, t) => { const v = m.get(k) ?? null; return t === "json" && v ? JSON.parse(v) : v; }, put: async (k, v) => m.set(k, v) };
  const env = { TRIGGER_TOKEN: "s", READINGS, ACCOUNT_TYPE: "postpaid", TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1" };
  const tick = async (d) => { const p = []; await worker.scheduled({ scheduledTime: T0 + d * DAY }, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
  return { m, tick };
};

test("changing the account during a read never mixes histories", async () => {
  const { m, tick } = setup("00000001");
  globalThis.fetch = async () => { m.set("account", "00000002"); return new Response(page("300")); };
  await tick(0);
  assert.equal(JSON.parse(m.get("postpaid:history:00000001")).length, 1);
  assert.ok(m.has("postpaid:status:00000001"));
  assert.ok(!m.has("postpaid:history:00000002") && !m.has("postpaid:status:00000002"));
});

test("a reminder isn't repeated after the amount was hidden for a while; every alert is dated", async () => {
  const { m, tick } = setup("00000001");
  let amount = "0", status = -1, sent = 0;
  globalThis.fetch = async (u) => (String(u).includes("telegram") ? (sent++, new Response("{}")) : new Response(page(amount, status)));
  const lastAlert = () => JSON.parse(m.get("postpaid:status:00000001")).lastAlertAt;
  await tick(0); assert.equal(lastAlert(), undefined);
  status = 1; await tick(0.5); assert.equal(sent, 1); assert.ok(lastAlert()); // active again
  amount = "300"; await tick(1); await tick(27); assert.equal(sent, 3); // new bill, due soon
  amount = undefined; await tick(27.5);
  amount = "300"; await tick(28); assert.equal(sent, 3);
});
