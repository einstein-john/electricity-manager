import { callWorker, reply } from "../../../lib/worker.js";
import { isLang } from "../../../lib/i18n.js";
import { rememberLang } from "../../../lib/request-lang.js";

// Changes the language here and, for someone signed in, of their alerts and emails too.
export async function PUT(req) {
  const { lang } = await req.json().catch(() => ({}));
  if (!isLang(lang)) return reply({ error: "Not found" }, 404);
  const { status, data } = await callWorker(req, "PUT", "/lang", { lang });
  if (status !== 200 && status !== 401) return reply(data, status);
  await rememberLang(lang);
  return reply({ ok: true }, 200);
}
