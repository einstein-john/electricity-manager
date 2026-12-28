import { cookies } from "next/headers";
import { callWorker, reply } from "../../../lib/worker.js";
import { COOKIE, cookieOptions } from "../../../lib/session.js";

// Trades the emailed link's token, or the typed code, for a session cookie.
export async function POST(req) {
  const { token, id, code } = await req.json().catch(() => ({}));
  const { status, data } = await callWorker(req, "POST", "/verify", { token, id, code });
  if (status !== 200) return reply(data, status);
  (await cookies()).set(COOKIE, data.session, cookieOptions(data.maxAge));
  return reply({ ok: true }, 200);
}
