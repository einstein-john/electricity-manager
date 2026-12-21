// "Send alert" button: asks the Worker to read the meter now and send a Telegram report.
export const dynamic = "force-dynamic";

export async function POST() {
  const { WORKER_URL, TRIGGER_TOKEN } = process.env;
  if (!WORKER_URL || !TRIGGER_TOKEN) return Response.json({ error: "WORKER_URL / TRIGGER_TOKEN not set" }, { status: 500 });
  const r = await fetch(`${WORKER_URL}/report?token=${encodeURIComponent(TRIGGER_TOKEN)}`, { cache: "no-store" });
  const body = await r.text();
  let json;
  try { json = JSON.parse(body); } catch { json = { error: body }; }
  return Response.json(json, { status: r.status });
}
