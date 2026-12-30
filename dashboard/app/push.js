// Notifications on this device: what the browser supports, and turning them on and off.
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.js";
import { api } from "./api.js";

const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// What stands in the way here, or null. iPhones and iPads only offer notifications to web apps
// opened from the Home Screen (iOS 16.4 or later), never in a browser tab.
function obstacle() {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return Notification.permission === "denied" ? "blocked" : null;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios) return "unsupported";
  return navigator.standalone || matchMedia("(display-mode: standalone)").matches ? "update" : "install";
}

const subscription = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();

// Whose notifications this browser gets. Kept here so that when someone else signs in, the last
// person's can be stopped even if VoltWise can't be reached.
const mark = {
  get: () => { try { return localStorage.pushFor; } catch { return null; } },
  set: (email) => { try { localStorage.pushFor = email; } catch {} },
};

// Asks the browser for permission. Edge and Chrome often show no question, only a small bell in the
// address bar, and answer nothing until it's clicked: `onQuiet` then lets the app say so. Allowing
// it in the site settings counts too.
async function askPermission(onQuiet) {
  const timer = setTimeout(onQuiet, 2500);
  let status, allowed;
  try {
    const answer = Notification.requestPermission(); // first, while it still counts as the tap
    status = await navigator.permissions?.query({ name: "notifications" }).catch(() => null);
    const changed = new Promise((done) => { allowed = () => status.state === "granted" && done("granted"); status?.addEventListener("change", allowed); });
    return await Promise.race([answer, changed]);
  } finally {
    clearTimeout(timer);
    status?.removeEventListener("change", allowed);
  }
}

export async function dropSubscription() {
  try { await (await subscription())?.unsubscribe(); } catch {}
}

// After an account is deleted: also forgets whose browser this was, which is kept as an email address.
export async function forgetDevice() {
  await dropSubscription();
  try { localStorage.removeItem("pushFor"); } catch {}
}

// `state` is null while checking, then on, off, error, or one of the obstacles above.
export function usePush(key, email) {
  const [state, setState] = useState(null);
  const [amounts, setAmounts] = useState(false);
  const [quiet, setQuiet] = useState(false); // the browser is waiting for an answer the person may not see

  // Also run when the app opens: if someone else used this browser before, their alerts stop here.
  useEffect(() => {
    if (!key || !email) return setState(null);
    let current = true;
    (async () => {
      const no = obstacle();
      if (no) return current && setState(no);
      let sub = await subscription();
      if (sub && mark.get() !== email) { await sub.unsubscribe(); sub = null; }
      const r = sub ? await api("POST", "push", { endpoint: sub.endpoint }) : { on: false };
      if (sub && !r.on) await sub.unsubscribe();
      if (current) { setState(r.on ? "on" : "off"); setAmounts(Boolean(r.amounts)); }
    })().catch(() => current && setState("error"));
    return () => { current = false; };
  }, [key, email]);

  // A second tap, also after leaving the tab and coming back, joins the one still running.
  const running = useRef(null);
  const once = (fn) => (running.current ??= fn().finally(() => { running.current = null; }));

  // The permission question has to come straight from the tap, so nothing may be awaited before it.
  const turnOn = useCallback(async () => {
    let answer;
    try { answer = await askPermission(() => setQuiet(true)); } finally { setQuiet(false); }
    if (answer === "denied") return setState("blocked");
    if (answer !== "granted") throw new Error(t("Your browser didn't get an Allow. Turn This device on again and choose Allow, or allow notifications under the icon to the left of the web address."));
    let sub;
    try {
      await navigator.serviceWorker.register("/sw.js");
      const reg = await navigator.serviceWorker.ready;
      await (await reg.pushManager.getSubscription())?.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    } catch (e) {
      console.error(e);
      throw new Error(t("This browser couldn't turn notifications on. Close it completely, open it and try again. ({error})", { error: `${e.name}: ${e.message}` }));
    }
    try {
      const { keys } = sub.toJSON();
      const r = await api("PUT", "push", { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth });
      mark.set(email); setAmounts(r.amounts); setState("on");
    } catch (e) { await sub.unsubscribe(); throw e; }
  }, [key, email]);

  const turnOff = useCallback(async () => {
    const sub = await subscription();
    if (sub) { await api("DELETE", "push", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    setState("off");
  }, []);

  const showAmounts = useCallback(async (on) => {
    const sub = await subscription();
    const r = sub ? await api("POST", "push", { endpoint: sub.endpoint, amounts: on }) : { on: false };
    setState(r.on ? "on" : "off"); setAmounts(Boolean(r.amounts));
  }, []);

  return { state, amounts, quiet, turnOn: () => once(turnOn), turnOff: () => once(turnOff), showAmounts: (on) => once(() => showAmounts(on)) };
}
