// Runs the real Worker in Cloudflare's local runtime (Miniflare) with a real local database.
// Every outside request goes to `net`, so tests never reach Kıb-Tek, Resend or Telegram.
import { readFileSync, readdirSync } from "node:fs";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";

const root = new URL("..", import.meta.url).pathname;
const src = (f) => ({ type: "ESModule", path: `${root}src/${f}`, contents: readFileSync(`${root}src/${f}`, "utf8") });
const schema = readdirSync(`${root}migrations`).sort().map((f) => readFileSync(`${root}migrations/${f}`, "utf8")).join("\n").replace(/--.*$/gm, "").split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);

export const kibPage = (acc, balance, limit = 400) =>
  `<script id="__NEXT_DATA__">{"props":{"pageProps":{"account":{"sAccNo":"${acc}","sPrepaid":true,"sCounterStatus":1,"dPrepaidLimit":"${limit}","dPrepaidBalance":"${balance}"}}}}</script>`;
// What Kıb-Tek's own page code reads for postpaid; not copied from a real postpaid account.
export const billPage = (acc, { amount, status = 1 } = {}) =>
  `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { account: { sAccNo: acc, sPrepaid: false, sCounterStatus: status }, amount } } })}</script>`;
const noAccount = `<script id="__NEXT_DATA__">{"page":"/","props":{"pageProps":{"sAccNoError":true}}}</script>`;

export async function start({ kv = {}, vars = {}, port } = {}) {
  const net = { balances: {}, bills: {}, emails: [], telegram: [], bots: {}, kib: [], emailStatus: 200, issues: [], githubStatus: 201, telegramStatus: 200, pushes: [], pushStatus: {} };
  const files = readdirSync(`${root}src`).filter((f) => f.endsWith(".js") && f !== "index.js");
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [src("index.js"), ...files.map(src)],
    modulesRoot: `${root}src`,
    compatibilityDate: "2025-01-01",
    d1Databases: ["DB"], kvNamespaces: ["READINGS"],
    ...(port ? { port } : {}),
    bindings: {
      TRIGGER_TOKEN: "secret", RESEND_API_KEY: "re_test", EMAIL_FROM: "VoltWise <login@example.com>", OWNER_EMAIL: "Owner@example.com",
      TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "1", TIMEZONE: "Europe/Athens", REPORT_HOUR: "9", READ_EVERY_HOURS: "3", LOW_BALANCE_TL: "200", SIGNUP: "invite", PUSH_CONTACT: "https://app.example.com", ...vars,
    },
    outboundService: async (req) => {
      const u = new URL(req.url);
      if (u.hostname === "api.resend.com") { net.emails.push(await req.json()); return Response.json({}, { status: net.emailStatus }); }
      if (u.hostname === "api.github.com") {
        net.issues.push({ path: u.pathname, auth: req.headers.get("authorization"), ...(await req.json()) });
        return Response.json({ number: net.issues.length, html_url: `https://github.com/x/y/issues/${net.issues.length}` }, { status: net.githubStatus });
      }
      if (u.hostname === "api.telegram.org") {
        const [, token, method] = u.pathname.match(/^\/bot(.+)\/(\w+)$/), body = await req.json();
        const bot = net.bots[token], fail = (status) => Response.json({ ok: false, description: "no" }, { status });
        if (method === "sendMessage") net.telegram.push({ token, ...body });
        if (net.telegramStatus !== 200) return fail(net.telegramStatus);
        if (method === "sendMessage") return bot || token === "t" ? Response.json({ ok: true, result: {} }) : fail(401);
        if (!bot) return fail(401);
        if (method === "getMe") return Response.json({ ok: true, result: { username: bot.name } });
        if (bot.busy) return fail(409);
        await net.onUpdates?.();
        return Response.json({ ok: true, result: body.offset < 0 ? bot.updates.slice(body.offset) : bot.updates.slice(0, body.limit) });
      }
      if (["fcm.googleapis.com", "web.push.apple.com", "wns2-par02p.notify.windows.com"].includes(u.hostname)) {
        net.pushes.push({ url: req.url, headers: Object.fromEntries(req.headers), body: Buffer.from(await req.arrayBuffer()) });
        await net.onPush?.();
        return new Response("", { status: net.pushStatus[req.url] || 201 });
      }
      if (u.hostname !== "online.kibtek.com") throw new Error(`Unexpected request to ${u.hostname}`);
      const acc = new URLSearchParams(await req.text()).get("sAccNo");
      net.kib.push(acc);
      await net.onKib?.();
      if (u.searchParams.get("t") === "postpaid") return new Response(acc in net.bills ? billPage(acc, net.bills[acc]) : noAccount);
      return new Response(acc in net.balances ? kibPage(acc, net.balances[acc]) : noAccount);
    },
  }));
  const db = await mf.getD1Database("DB");
  for (const s of schema) await db.prepare(s).run();
  const ns = await mf.getKVNamespace("READINGS");
  for (const [k, v] of Object.entries(kv)) await ns.put(k, typeof v === "string" ? v : JSON.stringify(v));

  const call = async (method, path, { body, session, ip = "1.1.1.1", token = "secret", headers = {} } = {}) => {
    const r = await mf.dispatchFetch(`https://w.dev${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, "x-client-ip": ip, ...(session ? { "x-session": session } : {}), ...headers },
    });
    const text = await r.text();
    return { status: r.status, headers: r.headers, ...(text.startsWith("{") ? JSON.parse(text) : { text }) };
  };
  const tick = async (iso) => (await mf.getWorker()).scheduled({ scheduledTime: new Date(iso), cron: "*/5 * * * *" });
  const askLink = (email, ip) => call("POST", "/app/login", { body: { email, appUrl: "https://app.example.com" }, ip });
  const lastLink = () => net.emails.at(-1).text.match(/signin#([0-9a-f]{64})/)[1];
  const lastCode = () => net.emails.at(-1).subject.slice(0, 6);
  const signIn = async (email) => { await askLink(email); return (await call("POST", "/app/verify", { body: { token: lastLink() } })).session; };
  return { mf, db, ns, net, call, tick, askLink, lastLink, lastCode, signIn, stop: () => mf.dispose() };
}
