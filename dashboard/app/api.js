import { t } from "../lib/i18n.js";
import { limitText, limitOf } from "../lib/limits.js";
import { trackAction } from "./analytics.js";

// Browser-side calls to this app's own /api routes. Throws with a message fit to show: errors come
// back in English and are translated here.
export async function api(method, path, body) {
  let r;
  try {
    r = await fetch(`/api/${path}`, { method, cache: "no-store", ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  } catch { throw new Error(t("You seem to be offline. Try again.")); }
  const j = await r.json().catch(() => ({}));
  const limit = limitOf(r, j);
  if (limit) throw Object.assign(new Error(limitText(limit)), { status: r.status, limit });
  if (!r.ok) throw Object.assign(new Error(j.error ? t(j.key || j.error, j.vars) : t("Something went wrong ({code})", { code: r.status })), { status: r.status, expired: j.expired });
  trackAction(method, path, body, j);
  return j;
}
