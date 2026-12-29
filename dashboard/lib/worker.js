// Calls the Worker's /app API from this app's server. The browser never sees the service token,
// and every answer is private to one person, so nothing here may be cached.
import { cookies } from "next/headers";
import { requestLang } from "./request-lang.js";
import { COOKIE } from "./session.js";

const reply = (body, status) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

export async function callWorker(req, method, path, body) {
  const { WORKER_URL, TRIGGER_TOKEN } = process.env;
  if (!WORKER_URL || !TRIGGER_TOKEN) return { status: 500, data: { error: "WORKER_URL / TRIGGER_TOKEN not set" } };
  const session = (await cookies()).get(COOKIE)?.value;
  const ip = req.headers.get("x-real-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  try {
    const r = await fetch(`${WORKER_URL.replace(/\/$/, "")}/app${path}`, {
      method, cache: "no-store",
      headers: {
        authorization: `Bearer ${TRIGGER_TOKEN.trim()}`, "x-client-ip": ip, "user-agent": "voltwise-dashboard", "x-lang": await requestLang(),
        ...(session ? { "x-session": session } : {}), ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, data: await r.json() };
  } catch (e) {
    console.error(`Worker ${method} ${path} failed:`, e.message);
    return { status: 502, data: { error: "VoltWise can't be reached right now. Try again in a minute." } };
  }
}

// A route that passes the request straight on.
export const pass = (method, path) => async (req) => {
  const body = method === "GET" ? undefined : await req.json().catch(() => ({}));
  const { status, data } = await callWorker(req, method, path, body);
  return reply(data, status);
};
export { reply };
