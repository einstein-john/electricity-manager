import { cookies } from "next/headers";
import { callWorker, reply } from "../../../lib/worker.js";
import { COOKIE } from "../../../lib/session.js";

export async function POST(req) {
  const { status, data } = await callWorker(req, "POST", "/logout", {});
  if (status !== 200 && status !== 401) return reply(data, status);
  (await cookies()).delete(COOKIE);
  return reply({ ok: true }, 200);
}
