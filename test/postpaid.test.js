import test from "node:test";
import assert from "node:assert/strict";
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

test("a rise after years without a change is still a new bill", () => {
  const h = addReading(build([[0, 0]]), { due: 300, active: true }, T0 + 731 * DAY);
  const a = analysePostpaid(h, T0 + 731 * DAY);
  assert.deepEqual(a.events.map((e) => e.kind), ["bill"]);
  assert.notEqual(a.open[0].dueBy, null);
});
