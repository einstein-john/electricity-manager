import test from "node:test";
import assert from "node:assert/strict";
import { actionFor, clean } from "./analytics.js";

test("only listed properties leave the browser, and addresses lose their secrets", () => {
  const secret = "a".repeat(64);
  const out = clean({
    event: "$pageview", uuid: "u", $set: { email: "me@example.com" }, $set_once: { $initial_current_url: `https://app.example/signin#${secret}` },
    properties: {
      token: "phc_x", distinct_id: "d", $host: "app.example", screen: "history",
      $current_url: `https://app.example/signin#${secret}`, $session_entry_url: `https://app.example/signin#${secret}`,
      $title: "123.45 TL", account: "00123456", email: "me@example.com", balance: 123.45,
    },
  });
  assert.deepEqual(out, {
    event: "$pageview", uuid: "u",
    properties: { token: "phc_x", distinct_id: "d", $host: "app.example", screen: "history", $current_url: "https://app.example/history", $pathname: "/history" },
  });
});

test("actions carry no personal details", () => {
  assert.deepEqual(actionFor("POST", "login", { email: "me@example.com" }, {}), { event: "sign-in email requested", details: {} });
  assert.deepEqual(actionFor("PUT", "meter", { account: "00123456", mine: true }, {}), { event: "electricity number saved", details: {} });
  assert.deepEqual(actionFor("PATCH", "meter", { meter: "m1", name: "Mum's flat" }, {}), { event: "meter renamed", details: {} });
  assert.deepEqual(actionFor("POST", "verify", { token: "secret" }, {}), { event: "signed in", details: { method: "link" } });
  assert.deepEqual(actionFor("POST", "verify", { id: "1", code: "123456" }, {}), { event: "signed in", details: { method: "code" } });
  assert.deepEqual(actionFor("POST", "feedback", { kind: "bug", title: "private" }, {}), { event: "feedback sent", details: { kind: "bug" } });
});

test("a report that reached nobody, and calls that aren't actions, are not counted", () => {
  assert.equal(actionFor("POST", "send", {}, { sent: [] }), null);
  assert.equal(actionFor("POST", "send", {}, { sent: ["email"] }).event, "report sent");
  assert.equal(actionFor("GET", "data"), null);
  assert.equal(actionFor("POST", "telegram", { reports: true }, {}), null);
  assert.deepEqual(actionFor("POST", "telegram", {}, {}), { event: "telegram connected", details: {} });
  assert.equal(actionFor("PUT", "telegram", { token: "secret" }, {}), null);
  assert.equal(actionFor("PUT", "members", { email: "me@example.com" }, {}), null);
});
