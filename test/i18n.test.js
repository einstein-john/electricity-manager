import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { TR } from "../src/tr.js";
import { translator } from "../src/i18n.js";
import { analyse, buildReport } from "../src/report.js";
import { start } from "./helpers.js";

const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });

test("every message has Turkish, with the same values", () => {
  const src = new URL("../src/", import.meta.url).pathname, missing = [];
  for (const f of readdirSync(src)) {
    const code = readFileSync(src + f, "utf8").replace(/^\s*\/\/.*$/gm, "");
    for (const m of code.matchAll(/\b(?:t|translator\([\w.]+\))\("((?:[^"\\]|\\.)+)"/g)) if (!(JSON.parse(`"${m[1]}"`) in TR)) missing.push(`${f}: ${m[1]}`);
  }
  assert.deepEqual(missing, [], "Add these to src/tr.js");
  const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [en, tr] of Object.entries(TR)) assert.equal(marks(tr), marks(en), en);
});

test("a Turkish report", () => {
  const reading = { accountNumber: "00123456", active: true, balance: 250.75, warningLimit: 400 };
  const r = buildReport(reading, analyse([], reading), {}, new Date("2026-03-13T10:00:00Z"), translator("tr"));
  assert.match(r.text, /Bakiye: 250,75 TL/);
  assert.equal(r.push.title, "Elektrik bakiyeniz azaldı");
  assert.doesNotMatch(r.text, /Balance|Account|limit of/);
});

run("each person gets their own language, in the app, by email and in alerts", { vars: { SIGNUP: "open" } }, async (w) => {
  const as = (lang, session) => (method, path, body) => w.call(method, path, { body, session, headers: { "x-lang": lang } });
  const sign = async (email, lang, chosen) => {
    await as(lang)("POST", "/app/login", { email, appUrl: "https://app.example.com" });
    return (await w.call("POST", "/app/verify", { body: { token: w.lastLink(), lang: chosen } })).session;
  };
  const ayse = await sign("ayse@example.com", "tr");
  assert.match(w.net.emails.at(-1).subject, /^VoltWise kodunuz: \d{6}$/);
  assert.match(w.net.emails.at(-1).html, /Giriş yap/);
  const bob = await sign("bob@example.com", "en");
  assert.match(w.net.emails.at(-1).subject, /is your VoltWise code/);

  // The first visit saves the language the app is shown in; later visits don't change it.
  assert.equal((await as("tr", ayse)("GET", "/app/data")).user.lang, "tr");
  assert.equal((await as("en", ayse)("GET", "/app/data")).user.lang, "tr");
  assert.equal((await as("en", bob)("GET", "/app/data")).user.lang, "en");

  Object.assign(w.net.balances, { "00111111": 500, "00222222": 500 });
  await as("tr", ayse)("PUT", "/app/meter", { account: "00111111", mine: true });
  await as("en", bob)("PUT", "/app/meter", { account: "00222222", mine: true });
  Object.assign(w.net.balances, { "00111111": 100, "00222222": 100 });
  w.net.emails.length = 0;
  await w.db.prepare("UPDATE meters SET next_read_at = 0").run();
  await w.tick(Date.now());
  const subjects = () => Object.fromEntries(w.net.emails.map((e) => [e.to[0], e.subject]));
  for (let i = 0; i < 40 && w.net.emails.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(subjects()["ayse@example.com"], /Düşük bakiye: elektrikte 100,00 TL kaldı/);
  assert.match(subjects()["bob@example.com"], /Low balance: 100.00 TL/);

  // Changing it, by hand or by choosing one before signing in.
  assert.equal((await as("tr", ayse)("PUT", "/app/lang", { lang: "xx" })).status, 404);
  assert.equal((await as("tr", ayse)("PUT", "/app/lang", { lang: "en" })).ok, true);
  assert.equal((await as("tr", ayse)("GET", "/app/data")).user.lang, "en");
  const again = await sign("ayse@example.com", "tr", "tr");
  assert.equal((await as("tr", again)("GET", "/app/data")).user.lang, "tr");

  // Errors stay in English, with their values apart for the app to translate.
  await as("tr", again)("POST", "/app/report");
  const e = await as("tr", again)("POST", "/app/report");
  assert.deepEqual([e.status, e.key, e.error], [429, "A report was sent recently. Try again in {n} min.", "A report was sent recently. Try again in 5 min."]);
});
