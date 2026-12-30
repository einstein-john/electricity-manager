// Sends to PostHog what lib/analytics.js allows. The small build of its library is used, which can't
// record the screen or load more code.
import { useEffect, useState } from "react";
import { actionFor, clean, flagIn, flagRequest } from "../lib/analytics.js";

const KEY = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
const HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST;

// Fetched apart from the app, so the app doesn't wait for it. Null when PostHog isn't set up.
const library = KEY && HOST && typeof window !== "undefined" ? import("posthog-js/dist/module.slim.no-external") : null;
library?.catch(() => {}); // blocked or offline
let posthog = null;

// Set up at the first event instead of when the page loads: by then /signin has taken the sign-in
// secret out of the address, so the library never sees it.
async function ready() {
  const lib = (await library).default;
  if (!posthog) {
    posthog = lib;
    posthog.init(KEY, {
      api_host: HOST, defaults: "2026-08-30", before_send: clean,
      person_profiles: "never", persistence: "localStorage",
      autocapture: false, rageclick: false, capture_pageview: false, capture_pageleave: false,
      capture_heatmaps: false, capture_dead_clicks: false, capture_exceptions: false, capture_performance: false,
      disable_session_recording: true, disable_surveys: true, advanced_disable_flags: true, // useFlag asks instead
      disable_external_dependency_loading: true,
    });
  }
  return posthog;
}

async function capture(event, details, options) {
  if (!library) return;
  try { (await ready()).capture(event, details, options); } catch {} // the app must work without it
}

// Whether a PostHog feature flag is on. Asked once someone is signed in, straight and not through the
// library, which would add details of its own. The last answer is kept, so the screen doesn't change
// while opening and PostHog being blocked or down changes nothing. Off until PostHog has said on.
export function useFlag(name, user) {
  const [on, setOn] = useState(false);
  const email = user?.email, owner = Boolean(user?.owner);
  useEffect(() => {
    if (!library || !email) return;
    let current = true;
    const key = `flag:${name}`;
    try { setOn(localStorage[key] === "on"); } catch {}
    (async () => {
      const id = (await ready()).get_distinct_id();
      const r = await fetch(`${HOST}/flags?v=2`, { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify(flagRequest(KEY, id, owner)), signal: AbortSignal.timeout(8000) });
      const now = r.ok ? flagIn(await r.json(), name) : null;
      if (!current || now === null) return;
      setOn(now);
      try { localStorage[key] = now ? "on" : "off"; } catch {}
    })().catch(() => {});
    return () => { current = false; };
  }, [name, email, owner]);
  return on;
}

export const trackScreen = (screen) => capture("$pageview", { screen });

// Sent at once, because signing in by link leaves the page straight after.
export function trackAction(method, path, sent, got) {
  const a = actionFor(method, path, sent, got);
  if (a) capture(a.event, a.details, { send_instantly: true, transport: "sendBeacon" });
}
