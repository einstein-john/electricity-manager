import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.js";

const OPEN = { vars: { SIGNUP: "open" } };
const run = (name, opts, fn) => test(name, async () => { const w = await start(opts); try { await fn(w); } finally { await w.stop(); } });
const TOKEN = `123456789:${"Ab-_".repeat(8)}xyz`;
const said = (text, id, type = "private") => ({ update_id: 1, message: { text, chat: { id, type } } });
const tg = (w, session, method, body = {}) => w.call(method, "/app/telegram", { session, body });
const row = (w) => w.db.prepare("SELECT * FROM telegram_bots").first();
const person = async (w, email, account, balance) => {
  w.net.balances[account] = balance;
  const session = await w.signIn(email);
  await w.call("PUT", "/app/meter", { session, body: { account, mine: true } });
  return session;
};
async function connect(w, s, chat = 42, token = TOKEN, name = "my_volt_bot") {
  const bot = (w.net.bots[token] = { name, updates: [] });
  const { code } = await tg(w, s, "PUT", { token });
  bot.updates.push(said(`/start ${code}`, chat));
  return tg(w, s, "POST");
}
const dueNow = (w) => w.db.prepare("UPDATE meters SET next_read_at = 0").run();
const EVENING = "2027-01-04T17:00:00Z", MIDNIGHT = "2027-01-04T22:00:00Z", MORNING = "2027-01-05T07:00:00Z"; // 19:00, 00:00 and 09:00 local

run("a pasted token finds the bot, and the code finds the right chat", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  const bot = (w.net.bots[TOKEN] = { name: "my_volt_bot", updates: [said("/start", 1), said("hello", 2)] });
  const r = await tg(w, s, "PUT", { token: `Done! Use this token to access the HTTP API:\n${TOKEN}\nKeep your token secure` });
  assert.deepEqual([r.status, r.state, r.bot], [200, "waiting", "my_volt_bot"]);
  assert.equal((await tg(w, s, "POST")).status, 409); // strangers wrote, but without the code
  bot.updates.push(said(`/start ${r.code}`, -5, "group"));
  assert.equal((await tg(w, s, "POST")).status, 409);
  assert.equal(w.net.telegram.length, 0);
  bot.updates.push(said(`/start ${r.code}`, 42));
  assert.equal((await tg(w, s, "POST")).state, "on");
  assert.deepEqual([w.net.telegram[0].token, w.net.telegram[0].chat_id], [TOKEN, 42]);
  const d = await w.call("GET", "/app/data", { session: s });
  assert.deepEqual([d.telegram.state, d.channels.telegram, d.channels.email], ["on", true, false]);
  assert.doesNotMatch(JSON.stringify([d, await row(w)]), /123456789:|Ab-_/); // never shown, never stored readable
  assert.equal((await tg(w, s, "DELETE")).state, "off");
  assert.equal(await row(w), null);
});

run("a code typed by hand works, also behind more than 100 older messages", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  const bot = (w.net.bots[TOKEN] = { name: "b_bot", updates: Array.from({ length: 150 }, (_, i) => said("hi", i + 1)) });
  const { code } = await tg(w, s, "PUT", { token: TOKEN });
  bot.updates.push(said(code, 42));
  assert.equal((await tg(w, s, "POST")).state, "on");
  assert.equal((await row(w)).chat_id, "42");
});

run("a name, a wrong token, a bot in use and Telegram being down are explained", OPEN, async (w) => {
  const s = await w.signIn("a@example.com");
  const put = (token) => tg(w, s, "PUT", { token });
  let r = await put("@my_volt_bot");
  assert.equal(r.status, 400); assert.match(r.error, /name isn't enough/);
  r = await put(TOKEN);
  assert.equal(r.status, 422); assert.match(r.error, /Copy it again/);
  w.net.bots[TOKEN] = { name: "x_bot", updates: [], busy: true };
  r = await put(TOKEN);
  assert.equal(r.status, 422); assert.match(r.error, /Another app/);
  w.net.telegramStatus = 500;
  assert.equal((await put(TOKEN)).status, 502);
  assert.equal(await row(w), null);
  assert.equal((await tg(w, s, "POST")).status, 409);
  assert.equal((await w.call("PUT", "/app/telegram", { body: { token: TOKEN } })).status, 401);
});

run("a low balance goes to that person's bot only, instead of email", OPEN, async (w) => {
  const a = await person(w, "a@example.com", "00777777", 500);
  await person(w, "b@example.com", "00888888", 900);
  await connect(w, a);
  w.net.telegram.length = 0; w.net.emails.length = 0;
  Object.assign(w.net.balances, { "00777777": 390, "00888888": 390 });
  await dueNow(w); await w.tick(EVENING);
  assert.deepEqual(w.net.telegram.map((m) => [m.token, m.chat_id, m.disable_notification]), [[TOKEN, "42", false]]);
  assert.match(w.net.telegram[0].text, /777777/);
  assert.deepEqual(w.net.emails.map((m) => m.to), [["b@example.com"]]);
});

run("when the bot stops working, alerts are emailed and the app says so, until it works again", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  await connect(w, s);
  const bot = w.net.bots[TOKEN];
  delete w.net.bots[TOKEN]; // token replaced in BotFather
  w.net.emails.length = 0;
  w.net.balances["00777777"] = 390;
  await dueNow(w); await w.tick(EVENING);
  assert.deepEqual(w.net.emails.map((m) => m.to), [["a@example.com"]]);
  const state = async () => (await w.call("GET", "/app/data", { session: s })).telegram.state;
  assert.equal(await state(), "broken");
  w.net.bots[TOKEN] = bot;
  assert.deepEqual((await w.call("POST", "/app/report", { session: s })).sent, ["telegram"]);
  assert.equal(await state(), "on");
  w.net.telegramStatus = 500; // a passing problem isn't the bot's fault
  await w.db.prepare("UPDATE meters SET status = '{}'").run();
  assert.deepEqual((await w.call("POST", "/app/report", { session: s })).sent, ["email"]);
  assert.equal(await state(), "on");
});

run("routine reports only for those who ask, and never by email", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  await connect(w, s);
  w.net.telegram.length = 0; w.net.emails.length = 0;
  await dueNow(w); await w.tick(MORNING);
  assert.equal(w.net.telegram.length, 0);
  assert.equal((await tg(w, s, "POST", { reports: true })).reports, true);
  await dueNow(w); await w.tick(MORNING);
  assert.deepEqual(w.net.telegram.map((m) => [m.chat_id, m.disable_notification]), [["42", true]]);
  delete w.net.bots[TOKEN];
  await dueNow(w); await w.tick("2027-01-06T07:00:00Z"); // the next day's report
  assert.equal(w.net.telegram.length, 2);
  assert.equal(w.net.emails.length, 0);
});

run("the owner keeps the built-in bot until their own is connected", { kv: { account: "00123456" } }, async (w) => {
  w.net.balances["00123456"] = 500;
  const s = await w.signIn("owner@example.com");
  const report = async () => { await w.db.prepare("UPDATE meters SET status = '{}'").run(); await w.call("POST", "/app/report", { session: s }); return w.net.telegram.at(-1).token; };
  w.net.bots[TOKEN] = { name: "x_bot", updates: [] };
  assert.equal((await tg(w, s, "PUT", { token: TOKEN })).builtin, true);
  assert.equal(await report(), "t"); // not finished yet
  await connect(w, s);
  assert.equal(await report(), TOKEN);
  await tg(w, s, "DELETE");
  assert.equal(await report(), "t");
});

run("disconnecting during the check wins, and removed people's bots are forgotten", {}, async (w) => {
  const o = await w.signIn("owner@example.com");
  await w.call("PUT", "/app/members", { session: o, body: { email: "a@example.com" } });
  const s = await w.signIn("a@example.com");
  const bot = (w.net.bots[TOKEN] = { name: "x_bot", updates: [] });
  bot.updates.push(said((await tg(w, s, "PUT", { token: TOKEN })).code, 42));
  w.net.onUpdates = () => w.db.prepare("DELETE FROM telegram_bots").run();
  assert.equal((await tg(w, s, "POST")).state, "off");
  w.net.onUpdates = null;
  assert.equal((await connect(w, s)).state, "on");
  await w.call("DELETE", "/app/members", { session: o, body: { email: "a@example.com" } });
  assert.equal(await row(w), null);
});

run("everything else works if the table is missing", OPEN, async (w) => {
  const s = await person(w, "a@example.com", "00777777", 500);
  await w.db.prepare("DROP TABLE telegram_bots").run();
  assert.equal((await w.call("GET", "/app/data", { session: s })).account, "00777777");
  w.net.emails.length = 0; w.net.balances["00777777"] = 390;
  await dueNow(w); await w.tick(EVENING);
  assert.equal(w.net.emails.length, 1);
});
