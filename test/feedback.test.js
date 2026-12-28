import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";
import { fence, redact } from "../src/feedback.js";

const vars = { SIGNUP: "open", GITHUB_TOKEN: "gh_test", GITHUB_REPO: "x/y" };
const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });
const send = (w, session, body) => w.call("POST", "/app/feedback", { session, body: { kind: "bug", title: "It broke", details: "", ...body } });

run("a report becomes a labelled issue that doesn't say who sent it", { vars }, async (w) => {
  const s = await w.signIn("ann@example.com");
  assert.equal((await w.call("GET", "/app/data", { session: s })).feedback, true);
  w.net.balances["00654321"] = 123;
  await w.call("PUT", "/app/meter", { session: s, body: { account: "00654321", mine: true } });
  const r = await send(w, s, { title: "Hi @someone\nsee #3", details: "I'm Ann@Example.com, meter 654 321.\n```\n@team <img src=x>" });
  assert.equal(r.status, 200);
  assert.equal(r.number, 1);
  const [i] = w.net.issues;
  assert.equal(i.path, "/repos/x/y/issues");
  assert.equal(i.auth, "Bearer gh_test");
  assert.deepEqual(i.labels, ["bug"]);
  assert.equal(i.title, "Hi @\u200bsomeone see #\u200b3");
  assert.doesNotMatch(JSON.stringify(i), /ann@|654|123/i);
  assert.ok(i.body.endsWith("\n````text\nI'm [email removed], meter [number removed].\n```\n@team <img src=x>\n````"));
  assert.equal((await w.db.prepare("SELECT issue FROM feedback").first()).issue, 1);
  await send(w, s, { kind: "feature" });
  assert.deepEqual(w.net.issues[1].labels, ["enhancement"]);
});

run("the owner hears about each report on Telegram, and a Telegram failure doesn't matter", { vars }, async (w) => {
  const s = await w.signIn("a@example.com");
  await send(w, s, { title: "From a@example.com: it broke" });
  assert.equal(w.net.telegram[0].text, "Bug report #1: From [email removed]: it broke\nhttps://github.com/x/y/issues/1");
  assert.equal(w.net.telegram[0].disable_notification, false);
  w.net.telegramStatus = 500;
  assert.equal((await send(w, s)).status, 200);
  w.net.githubStatus = 500;
  await send(w, s);
  assert.equal(w.net.telegram.length, 2);
});

run("reports need a session, a kind, and a title of sensible length", { vars }, async (w) => {
  assert.equal((await send(w, undefined)).status, 401);
  const s = await w.signIn("a@example.com");
  for (const bad of [{ kind: "toString" }, { title: " " }, { title: {} }, { title: "x".repeat(101) }, { details: "x".repeat(3001) }]) assert.equal((await send(w, s, bad)).status, 400);
  assert.equal(w.net.issues.length, 0);
});

run("each person can send 5 a day, even all at once, and everyone together 30", { vars }, async (w) => {
  const a = await w.signIn("a@example.com"), b = await w.signIn("b@example.com");
  const all = await Promise.all(Array.from({ length: 8 }, () => send(w, a)));
  assert.equal(all.filter((r) => r.status === 200).length, 5);
  assert.equal(all.filter((r) => r.status === 429).length, 3);
  assert.equal((await send(w, b)).status, 200);
  for (let i = 0; i < 24; i++) await w.db.prepare("INSERT INTO feedback (id, user_id, kind, t) VALUES (?, ?, 'bug', ?)").bind(`x${i}`, `u${i}`, Date.now()).run();
  assert.equal((await send(w, b)).status, 429);
  await w.db.prepare("UPDATE feedback SET t = 1").run();
  assert.equal((await send(w, a)).status, 200);
});

run("when GitHub refuses, the person can try again and nothing leaks", { vars }, async (w) => {
  const s = await w.signIn("a@example.com");
  w.net.githubStatus = 401;
  for (let i = 0; i < 6; i++) {
    const r = await send(w, s);
    assert.equal(r.status, 502);
    assert.doesNotMatch(r.error, /GitHub|401/);
  }
  w.net.githubStatus = 201;
  assert.equal((await send(w, s)).status, 200);
});

run("without the GitHub settings the form is off", { vars: { SIGNUP: "open" } }, async (w) => {
  const s = await w.signIn("a@example.com");
  assert.equal((await w.call("GET", "/app/data", { session: s })).feedback, false);
  assert.equal((await send(w, s)).status, 503);
});

test("personal numbers go, everyday ones stay", () => {
  assert.equal(redact("On 2026-12-28 at 10:30 it said 1250.75 TL", "a@b.co", ["00123456"]), "On 2026-12-28 at 10:30 it said 1250.75 TL");
  assert.equal(redact("00123456, 123456, 00 12-34 56", null, ["00123456"]), "[number removed], [number removed], [number removed]");
  assert.equal(redact("call +90 533 000 00 00 or 05330000000", null, []), "call [number removed] or [number removed]");
});

test("the code block can't be closed early, and long lines wrap", () => {
  assert.ok(fence("a ````` b").startsWith("``````text\n"));
  const lines = fence(`${"word ".repeat(60)}\n\nnext`).split("\n");
  assert.ok(lines.every((l) => l.length <= 90));
  assert.equal(lines.at(-3), "");
});
