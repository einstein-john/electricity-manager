// Proxies the Worker's /history (stored readings only). The token stays on the server.
export const dynamic = "force-dynamic";

export async function GET() {
  const { WORKER_URL, TRIGGER_TOKEN, TIMEZONE } = process.env;
  if (!WORKER_URL || !TRIGGER_TOKEN) return Response.json({ error: "WORKER_URL / TRIGGER_TOKEN not set" }, { status: 500 });
  const url = `${WORKER_URL.replace(/\/$/, "")}/history?hours=840&token=${encodeURIComponent(TRIGGER_TOKEN.trim())}`;

  let r;
  try {
    r = await fetch(url, { cache: "no-store", headers: { accept: "application/json", "user-agent": "voltwise-dashboard" } });
  } catch (e) {
    console.error("Worker fetch failed:", e);
    return Response.json({ error: `Could not reach the Worker: ${e.message}` }, { status: 502, headers: { "cache-control": "no-store" } });
  }
  if (!r.ok) {
    const body = (await r.text()).slice(0, 200);
    console.error(`Worker returned ${r.status}: ${body}`);
    return Response.json({ error: `Worker returned ${r.status}: ${body}` }, { status: 502, headers: { "cache-control": "no-store" } });
  }
  const data = await r.json();
  // Readings change hourly: let Vercel's edge cache good responses for 5 minutes
  // (the password check in middleware still runs on every request).
  return Response.json(
    { ...data, timezone: TIMEZONE || "Europe/Istanbul" },
    { headers: { "cache-control": "private, max-age=0", "cdn-cache-control": "max-age=300, stale-while-revalidate=60" } },
  );
}
