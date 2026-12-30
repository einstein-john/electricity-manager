// Telegram messages. The owner's bot comes from the Worker's secrets; anyone (the owner too) can
// connect a bot of their own in the app, which then sends only to them.
import { translator } from "./i18n.js";
import { fail, json, open, randomToken, seal } from "./util.js";

const REFUSED = [400, 401, 403, 404]; // the token was replaced, or the bot was deleted or blocked

async function call(token, method, body = {}) {
  let r;
  try {
    r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
  } catch { throw Object.assign(new Error("Telegram didn't answer"), { status: 0 }); } // the original error could name the address, and so the token
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Telegram HTTP ${r.status}: ${String(j.description ?? "").slice(0, 200)}`), { status: r.status });
  return j.result;
}

const message = (chat, text, quiet) => ({ chat_id: chat, text, disable_notification: quiet });

export const ownerBot = (env) => Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);

// Sends through the owner's bot. Throws if Telegram refuses it.
export const sendTelegram = (env, text, { quiet = false } = {}) => call(env.TELEGRAM_BOT_TOKEN, "sendMessage", message(env.TELEGRAM_CHAT_ID, text, quiet));

// A person's own bot, or null. A database problem here must never stop their other alerts.
export async function botFor(env, user) {
  try { return await env.DB.prepare("SELECT * FROM telegram_bots WHERE user_id = ?").bind(user.id).first(); } catch (e) { console.error(e.message); return null; }
}

// Sends through a person's own bot, and remembers whether it still works so the app can say so.
export async function sendOwn(env, row, text, { quiet = false } = {}) {
  let broken = 0;
  try {
    const token = await open(env.TRIGGER_TOKEN, row.token, row.user_id).catch(() => { throw Object.assign(new Error("The saved Telegram token can't be read"), { status: 401 }); });
    await call(token, "sendMessage", message(row.chat_id, text, quiet));
  } catch (e) {
    broken = REFUSED.includes(e.status) ? 1 : row.broken;
    throw e;
  } finally {
    // Only this bot: the person may have connected another one in the meantime.
    if (broken !== row.broken) await env.DB.prepare("UPDATE telegram_bots SET broken = ? WHERE user_id = ? AND code = ?").bind(broken, row.user_id, row.code).run().catch((e) => console.error(e.message));
  }
}

// What the app shows. `builtin`: the owner's bot from the secrets is there as well.
export function describe(env, user, row) {
  const builtin = Boolean(user.is_owner) && ownerBot(env);
  if (!row) return { state: "off", builtin };
  if (!row.chat_id) return { state: "waiting", builtin, bot: row.bot, code: row.code };
  return { state: row.broken ? "broken" : "on", builtin, bot: row.bot, reports: Boolean(row.reports) };
}

// /app/telegram, for the signed-in person:
//   PUT    {token}    -> check the bot and give a code to send it
//   POST   {}         -> look for that code in the bot's messages: whoever sent it is the chat
//   POST   {reports}  -> routine reports on or off
//   DELETE            -> forget the bot
export async function telegramSetup(env, user, method, body) {
  const db = env.DB;
  const now = async () => json(describe(env, user, await botFor(env, user)));
  if (method === "DELETE") {
    await db.prepare("DELETE FROM telegram_bots WHERE user_id = ?").bind(user.id).run();
    return now();
  }
  if (method === "PUT") return addBot(env, user, body, now);
  if (method !== "POST") return json({ error: "Not found" }, 404);
  if (typeof body.reports === "boolean") {
    await db.prepare("UPDATE telegram_bots SET reports = ? WHERE user_id = ?").bind(Number(body.reports), user.id).run();
    return now();
  }
  return findChat(env, user, now);
}

async function addBot(env, user, body, now) {
  // People may paste BotFather's whole message, so look for the token inside it.
  const token = String(body.token ?? "").slice(0, 5000).match(/(?<!\d)\d{5,16}:[\w-]{30,64}(?![\w-])/)?.[0];
  if (!token) return json({ error: "That isn't a bot token. BotFather sends it when the bot is made, and it looks like 123456789:ABCdef… The bot's name isn't enough." }, 400);
  let me;
  try {
    me = await call(token, "getMe");
    await call(token, "getUpdates", { limit: 1 }); // refused if another app is already using the bot
  } catch (e) { return problem(e); }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM telegram_bots WHERE chat_id IS NULL AND set_at < ?").bind(Date.now() - 24 * 3600e3), // set-ups nobody finished
    env.DB.prepare("INSERT OR REPLACE INTO telegram_bots (user_id, token, bot, code, set_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)")
      .bind(user.id, await seal(env.TRIGGER_TOKEN, token, user.id), me.username, randomToken().slice(0, 10), Date.now()),
  ]);
  return now();
}

// Anyone can find a bot and write to it, so only a private chat that sent the code counts.
async function findChat(env, user, now) {
  const row = await botFor(env, user);
  if (!row) return json({ error: "Paste your bot's token first" }, 409);
  if (row.chat_id) return now();
  let chat;
  try {
    const token = await open(env.TRIGGER_TOKEN, row.token, user.id).catch(() => { throw Object.assign(new Error("The saved Telegram token can't be read"), { status: 401 }); });
    const find = (list) => list.find(({ message: m }) => m?.chat?.type === "private" && [row.code, `/start ${row.code}`].includes(m.text?.trim()))?.message.chat.id;
    const list = await call(token, "getUpdates", { limit: 100 });
    chat = find(list);
    // Telegram gives the oldest messages first; a busy bot's newest have to be asked for.
    if (!chat && list.length === 100) chat = find(await call(token, "getUpdates", { offset: -100, limit: 100 }));
    if (!chat) return fail(409, "Nothing from you yet. Open @{bot} in Telegram, press Start, then come back here.", { bot: row.bot });
    await call(token, "sendMessage", message(chat, `✅ ${translator(user.lang)("VoltWise is connected. Your electricity alerts will come here.")}`, false));
  } catch (e) { return problem(e); }
  // Unless it was disconnected or replaced while we were asking Telegram.
  await env.DB.prepare("UPDATE telegram_bots SET chat_id = ? WHERE user_id = ? AND code = ?").bind(String(chat), user.id, row.code).run();
  return now();
}

function problem(e) {
  console.error(e.message);
  if (e.status === 409) return json({ error: "Another app is already using this bot. Make a new one with BotFather, just for VoltWise." }, 422);
  if (e.status === 401 || e.status === 404) return json({ error: "Telegram doesn't know this token. Copy it again from BotFather." }, 422);
  return json({ error: "Telegram didn't answer. Try again in a minute." }, 502);
}
