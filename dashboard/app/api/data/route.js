import { callWorker, reply } from "../../../lib/worker.js";

export const dynamic = "force-dynamic";

export async function GET(req) {
  const { status, data } = await callWorker(req, "GET", `/data?meter=${encodeURIComponent(new URL(req.url).searchParams.get("meter") || "")}`);
  return reply({ ...data, timezone: process.env.TIMEZONE || "Europe/Athens" }, status);
}
