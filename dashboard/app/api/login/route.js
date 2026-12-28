import { callWorker, reply } from "../../../lib/worker.js";

// Asks for a sign-in email. The link's address comes from our own settings, never from the
// request, so nobody can have a link to another site emailed out.
export async function POST(req) {
  const { APP_URL, VERCEL_PROJECT_PRODUCTION_URL } = process.env;
  const appUrl = APP_URL || (VERCEL_PROJECT_PRODUCTION_URL && `https://${VERCEL_PROJECT_PRODUCTION_URL}`);
  if (!appUrl) return reply({ error: "APP_URL not set" }, 500);
  const { email } = await req.json().catch(() => ({}));
  const { status, data } = await callWorker(req, "POST", "/login", { email, appUrl });
  return reply(data, status);
}
