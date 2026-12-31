import { cookies } from "next/headers";
import { callWorker, reply } from "../../../lib/worker.js";
import { COOKIE } from "../../../lib/session.js";

// Deletes the signed-in person's account for good. `shared` says what happens to apartments they manage.
export async function DELETE(req) {
  const { status, data } = await callWorker(req, "DELETE", "/account", await req.json().catch(() => ({})));
  if (status === 200 || status === 401) (await cookies()).delete(COOKIE);
  return reply(data, status);
}
