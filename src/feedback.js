// Turns a bug report or feature request from the app into a GitHub issue. Issues may be public, so
// nothing about the sender goes along, and their text can't ping people, link or format anything.
import { sendTelegram } from "./notify.js";
import { json } from "./util.js";

const PER_PERSON = 5, ALL_TOGETHER = 30; // a day
export const MAX_TITLE = 100, MAX_DETAILS = 3000;
const KINDS = { bug: { label: "bug", name: "Bug report" }, feature: { label: "enhancement", name: "Feature request" } };

export const feedbackReady = (env) => Boolean(env.GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPO || ""));

export async function sendFeedback(env, user, body) {
  const db = env.DB, now = Date.now(), day = now - 24 * 3600e3;
  if (!feedbackReady(env)) return json({ error: "Reports can't be sent right now. Try again later." }, 503);
  const kind = Object.hasOwn(KINDS, body.kind) ? KINDS[body.kind] : null;
  if (!kind) return json({ error: "Choose a bug or a feature" }, 400);
  const title = clean(body.title).replace(/\s+/g, " "), details = clean(body.details);
  if (title.length < 3) return json({ error: "Add a short title" }, 400);
  if (title.length > MAX_TITLE || details.length > MAX_DETAILS) return json({ error: "That's too long. Shorten it and try again." }, 400);

  // Counted and recorded in one statement, so parallel requests can't slip past the limits.
  const id = crypto.randomUUID();
  const counts = "(SELECT COUNT(*) FROM feedback WHERE user_id = ?2 AND t > ?5) AS mine, (SELECT COUNT(*) FROM feedback WHERE t > ?5) AS everyone";
  const saved = await db.prepare(
    `INSERT INTO feedback (id, user_id, kind, t) SELECT ?1, ?2, ?3, ?4 FROM (SELECT ${counts}) WHERE mine < ?6 AND everyone < ?7`,
  ).bind(id, user.id, body.kind, now, day, PER_PERSON, ALL_TOGETHER).run();
  if (!saved.meta.changes) return json({ error: "Too many reports today. Try again tomorrow." }, 429);

  const { results } = await db.prepare("SELECT account FROM meters WHERE user_id = ?").bind(user.id).all();
  const hide = (s) => redact(s, user.email, results.map((m) => m.account));
  let issue;
  try {
    issue = await createIssue(env, {
      title: hide(title).replace(/[@#]/g, "$&\u200b").slice(0, 250), // GitHub allows 256
      body: `${kind.name} sent from the VoltWise app. The text is shown as the person wrote it.\n\n${fence(hide(details) || "(no details)")}`,
      labels: [kind.label],
    });
  } catch (e) {
    console.error(e.message);
    await db.prepare("DELETE FROM feedback WHERE id = ?").bind(id).run(); // a failed try doesn't count
    return json({ error: "That couldn't be sent. Try again in a few minutes." }, 502);
  }
  await db.prepare("UPDATE feedback SET issue = ? WHERE id = ?").bind(issue.number, id).run();
  // GitHub doesn't notify the owner about issues made with their own token, so Telegram does.
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    await sendTelegram(env, `${kind.name} #${issue.number}: ${hide(title)}\n${issue.html_url}`).catch((e) => console.error(e.message));
  }
  return json({ number: issue.number, url: issue.html_url });
}

async function createIssue(env, issue) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json",
      "x-github-api-version": "2026-03-10", "user-agent": "voltwise",
    },
    body: JSON.stringify(issue),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// Drops control and invisible direction-changing characters, keeping line breaks.
const clean = (s) => (typeof s === "string" ? s : "").replace(/\r\n?/g, "\n").replace(/[^\P{C}\n\t]/gu, "").trim();

// A safety net for things people paste without thinking: their own electricity numbers (however
// they're spaced, with or without the leading zeros), email addresses, phone and other long numbers.
export function redact(text, email, accounts) {
  let out = email ? text.replaceAll(new RegExp(email.replace(/[^\w\s]/g, "\\$&"), "gi"), "[email removed]") : text;
  out = out.replace(/[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[^\s@<>()[\]"',;:]+/g, "[email removed]");
  for (const a of accounts) {
    const digits = a.replace(/^0+(?=\d{4})/, "");
    out = out.replace(new RegExp(`(?<!\\d)(?:0[\\s*-]*)*${digits.split("").join("[\\s*-]*")}(?!\\d)`, "g"), "[number removed]");
  }
  return out.replace(/\+\d[\d ()-]{7,}\d|\d{7,}/g, "[number removed]");
}

// A code block longer than any run of backticks inside it: nothing in the text can end it early,
// and GitHub ignores mentions, links, images and HTML there. Long lines are wrapped to stay readable.
export function fence(text) {
  const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  const wrapped = text.split("\n").map((l) => l.replace(/(.{1,90})(?:\s+|$)/g, "$1\n").trimEnd()).join("\n");
  return `${ticks}text\n${wrapped}\n${ticks}`;
}
