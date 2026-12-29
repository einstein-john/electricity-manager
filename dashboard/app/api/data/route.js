import { callWorker, reply } from "../../../lib/worker.js";
import { isLang } from "../../../lib/i18n.js";
import { chosenLang, rememberLang } from "../../../lib/request-lang.js";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const { status, data } = await callWorker(req, "GET", `/data?meter=${encodeURIComponent(new URL(req.url).searchParams.get("meter") || "")}`);
  // The language saved with the account goes along to every device; page.js reloads if it differs.
  const lang = data.user?.lang;
  if (isLang(lang) && lang !== (await chosenLang())) await rememberLang(lang);
  return reply({ ...data, timezone: process.env.TIMEZONE || "Europe/Athens" }, status);
}
