import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { TR } from "./tr.js";
import { fill, pickLang, setLang, t } from "./i18n.js";
import { ago, fmtWhen } from "./derive.js";

const root = new URL("..", import.meta.url).pathname;
const read = (dir) => readdirSync(root + dir, { recursive: true }).filter((f) => f.endsWith(".js") && !f.endsWith(".test.js")).map((f) => [f, readFileSync(`${root}${dir}/${f}`, "utf8").replace(/^\s*\/\/.*$/gm, "")]);
const STRING = String.raw`"((?:[^"\\]|\\.)+)"`;
const find = (code, before) => [...code.matchAll(new RegExp(before + STRING, "g"))].map((m) => JSON.parse(`"${m[1]}"`));

// Never seen by people.
const INTERNAL = ["signed-out", "appUrl required", "Not found", "WORKER_URL / TRIGGER_TOKEN not set", "APP_URL not set"];

test("everything in t() and rich() has Turkish", () => {
  const missing = [...read("app"), ...read("lib")].flatMap(([f, code]) => find(code, String.raw`\b(?:t|rich)\(\s*`).filter((s) => !(s in TR)).map((s) => `${f}: ${s}`));
  assert.deepEqual(missing, [], "Add these to lib/tr.js");
});

test("errors from the server have Turkish", { skip: !existsSync(`${root}../src/app.js`) }, () => {
  const files = [...read("../src").filter(([f]) => f !== "index.js"), ...read("app/api"), ...read("lib")];
  const missing = files.flatMap(([f, code]) => [...find(code, String.raw`\berror: `), ...find(code, String.raw`\bfail\(\d+, `)].filter((s) => !(s in TR) && !INTERNAL.includes(s)).map((s) => `${f}: ${s}`));
  assert.deepEqual(missing, [], "Add these to lib/tr.js");
});

// Catches the usual slips: words straight between tags, or in an attribute people see or hear.
test("text on the screens goes through t()", () => {
  const NAMES = ["Telegram"];
  const screens = read("app").filter(([f]) => !f.startsWith("api")).map(([f, code]) => [f, code.replace(new RegExp(String.raw`\b(t|rich)\(\s*` + STRING, "g"), "$1(0")]);
  const bare = screens.flatMap(([f, code]) => [
    ...[...code.matchAll(/<\/?[a-zA-Z][^<>]*>\s*([A-Z0-9][^<>{}]*[a-z]{2}[^<>{}]*)(?=[<{])/g)].map((m) => m[1]),
    ...find(code, String.raw`\b(?:aria-label|title|label|sub|alt)=`),
  ].filter((s) => !NAMES.includes(s)).map((s) => `${f}: ${s.trim()}`));
  assert.deepEqual(bare, [], "Write these as {t(\"…\")}");
});

test("translations keep the same values and tags", () => {
  const marks = (s) => (s.match(/\{\w+\}|<\/?\w+>/g) || []).sort().join();
  for (const [en, tr] of Object.entries(TR)) assert.equal(marks(tr), marks(en), en);
});

test("the language chosen before wins, then the browser's", () => {
  assert.equal(pickLang("tr", "en-GB"), "tr");
  assert.equal(pickLang("xx", "ru,tr-TR;q=0.8,en;q=0.5"), "tr");
  assert.equal(pickLang(null, "en-US,en;q=0.9,tr;q=0.8"), "en");
  assert.equal(pickLang(null, null), "en");
});

test("Turkish text, dates and fallback", () => {
  const now = Date.parse("2026-03-13T10:00:00Z");
  setLang("tr");
  try {
    assert.equal(ago("2026-03-13T09:30:00Z", now), "30 dakika önce güncellendi");
    assert.equal(fmtWhen("2026-03-12T09:30:00Z", "Europe/Athens", now), "Dün, 11:30");
    assert.match(fmtWhen("2026-03-01T09:30:00Z", "Europe/Athens", now), /Mar/);
    assert.equal(t("Not translated {n}", { n: 1 }), "Not translated 1");
  } finally { setLang("en"); }
  assert.equal(fill("{a} {b}", { a: "{b}", b: 2 }), "{b} 2"); // a value is never filled in again
});
