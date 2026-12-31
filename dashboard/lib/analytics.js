// What PostHog is told: which screens are opened and which actions work. Never who, and never any
// amount, electricity number or email. Off unless both NEXT_PUBLIC_POSTHOG_* variables are set.

// Calls to this app's /api routes that count as an action, by method and path. A function gets what
// was sent and answered, and returns the event's details, or null when it shouldn't be counted.
const ACTIONS = {
  "POST login": ["sign-in email requested"],
  "POST verify": ["signed in", (sent) => ({ method: sent.token ? "link" : "code" })],
  "POST logout": ["signed out"],
  "DELETE account": ["account deleted"],
  "PUT meter": ["electricity number saved"],
  "PATCH meter": ["meter renamed"],
  "DELETE meter": ["meter removed"],
  "POST invites": ["invitation made"],
  "DELETE invites": ["invitation cancelled"],
  "PUT join": ["apartment joined"],
  "DELETE people": ["person removed from apartment"],
  "PUT manager": ["apartment manager changed"],
  "PUT limit": ["warning level changed"],
  "POST send": ["report sent", (_, got) => (got?.sent?.length ? {} : null)],
  "POST feedback": ["feedback sent", (sent) => ({ kind: sent.kind === "bug" ? "bug" : "feature" })],
  "PUT push": ["notifications turned on"],
  "DELETE push": ["notifications turned off"],
  "POST telegram": ["telegram connected", (sent) => ("reports" in sent ? null : {})], // else the daily report's checkbox
  "DELETE telegram": ["telegram disconnected"],
};

export function actionFor(method, path, sent, got) {
  const action = ACTIONS[`${method} ${path}`];
  if (!action) return null;
  const details = action[1] ? action[1](sent || {}, got) : {};
  return details && { event: action[0], details };
}

// Feature flags. PostHog is asked with this browser's anonymous number and whether it's the owner's,
// so a flag can be on for the owner first (release condition: person property owner = true).
export const flagRequest = (token, id, owner) => ({ api_key: token, distinct_id: id, person_properties: { owner: Boolean(owner) } });

// true or false, or null when the answer doesn't say (over PostHog's limit, or it couldn't work the flag out).
export function flagIn(answer, name) {
  const flag = answer?.flags?.[name];
  if (flag) return flag.enabled === true;
  return !answer?.flags || answer.errorsWhileComputingFlags || answer.quotaLimited?.includes("feature_flags") ? null : false;
}

// PostHog's library adds dozens of properties by itself, some with the full web address, and
// sign-in links carry a secret in theirs. Only what is listed here leaves the browser.
const KEEP = new Set([
  "token", "distinct_id", "$device_id", "$session_id", "$window_id", "$insert_id", "$time",
  "$lib", "$lib_version", "$process_person_profile", "$is_identified", "$config_defaults",
  "$browser", "$browser_version", "$os", "$os_version", "$device_type", "$browser_language",
  "$screen_width", "$screen_height", "$viewport_width", "$viewport_height", "$timezone",
  "$host", "$referring_domain", "screen", "method", "kind",
]);

export function clean(e) {
  if (!e) return null;
  const all = e.properties || {};
  const properties = Object.fromEntries(Object.entries(all).filter(([k]) => KEEP.has(k)));
  // The app has one address for every screen, so screens are reported as if each had its own.
  const path = all.screen ? `/${all.screen}` : "/";
  if (all.$host) Object.assign(properties, { $current_url: `https://${all.$host}${path}`, $pathname: path });
  const { $set, $set_once, ...rest } = e;
  return { ...rest, properties };
}
