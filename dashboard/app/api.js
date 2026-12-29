import { trackAction } from "./analytics.js";

// Browser-side calls to this app's own /api routes. Throws with a message fit to show.
export async function api(method, path, body) {
  let r;
  try {
    r = await fetch(`/api/${path}`, { method, cache: "no-store", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  } catch { throw new Error("You seem to be offline. Try again."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Something went wrong (${r.status})`), { status: r.status, expired: j.expired });
  trackAction(method, path, body, j);
  return j;
}
