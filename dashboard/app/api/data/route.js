// Proxies the Worker's /history (stored readings only). The token stays on the server.
export const dynamic = "force-dynamic";

export async function GET() {
  const { WORKER_URL, TRIGGER_TOKEN, TIMEZONE } = process.env;
  if (!WORKER_URL || !TRIGGER_TOKEN) return Response.json({ error: "WORKER_URL / TRIGGER_TOKEN not set" }, { status: 500 });
  const url = `${WORKER_URL}/history?hours=840&token=${encodeURIComponent(TRIGGER_TOKEN)}`;
  // Readings change hourly; cache on Vercel for 5 minutes to keep Worker calls minimal.
  const r = await fetch(url, { next: { revalidate: 300 } });
  if (!r.ok) return Response.json({ error: `Worker returned ${r.status}` }, { status: 502 });
  const data = await r.json();
  return Response.json({ ...data, timezone: TIMEZONE || "Europe/Istanbul" }, { headers: { "cache-control": "private, no-store" } });
}
