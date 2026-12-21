import { cookies } from "next/headers";
import { COOKIE, MAX_AGE, createSession, safeEqual, clientIp } from "../../../lib/session.js";

export const dynamic = "force-dynamic";

// Checks the PIN here, and asks the Worker to count the attempt for this IP
// (10 wrong PINs and the IP is blocked until you unblock it).
export async function POST(req) {
  const { WORKER_URL, TRIGGER_TOKEN, DASHBOARD_PIN } = process.env;
  if (!DASHBOARD_PIN || !WORKER_URL || !TRIGGER_TOKEN) return Response.json({ error: "Dashboard not configured" }, { status: 500 });

  const { pin } = await req.json().catch(() => ({}));
  const ip = clientIp(req);
  const ok = typeof pin === "string" && safeEqual(pin, DASHBOARD_PIN);

  const r = await fetch(`${WORKER_URL.replace(/\/$/, "")}/auth/attempt?token=${encodeURIComponent(TRIGGER_TOKEN.trim())}`, {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json", "user-agent": "voltwise-dashboard" },
    body: JSON.stringify({ ip, ok }),
  });
  if (!r.ok) {
    console.error(`Worker /auth/attempt returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return Response.json({ error: "Login is unavailable right now" }, { status: 502 });
  }
  const verdict = await r.json();
  if (verdict.blocked) return Response.json({ error: "blocked" }, { status: 403 });
  if (!verdict.ok) return Response.json({ error: "wrong", remaining: verdict.remaining }, { status: 401 });

  (await cookies()).set(COOKIE, await createSession(), {
    httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: MAX_AGE,
  });
  return Response.json({ ok: true });
}
