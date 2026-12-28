// Notifications on this device: what the browser supports, and turning them on and off.
import { useCallback, useEffect, useState } from "react";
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

export async function dropSubscription() {
  try { await (await subscription())?.unsubscribe(); } catch {}
}

// `state` is null while checking, then on, off, error, or one of the obstacles above.
export function usePush(key, email) {
  const [state, setState] = useState(null);
  const [amounts, setAmounts] = useState(false);

  // Also run when the app opens: if someone else used this browser before, their alerts stop here.
  useEffect(() => {
    if (!key || !email) return setState(null);
    let current = true;
    (async () => {
      const no = obstacle();
      if (no) return current && setState(no);
      const sub = await subscription();
      const r = sub ? await api("POST", "push", { endpoint: sub.endpoint }) : { on: false };
      if (sub && !r.on) await sub.unsubscribe();
      if (current) { setState(r.on ? "on" : "off"); setAmounts(Boolean(r.amounts)); }
    })().catch(() => current && setState("error"));
    return () => { current = false; };
  }, [key, email]);

  // The permission question has to come straight from the tap, so nothing may be awaited before it.
  const turnOn = useCallback(async () => {
    const answer = await Notification.requestPermission();
    if (answer === "denied") return setState("blocked");
    if (answer !== "granted") throw new Error("Your browser needs your permission. Tap Turn on again and choose Allow.");
    let sub;
    try {
      await navigator.serviceWorker.register("/sw.js");
      const reg = await navigator.serviceWorker.ready;
      await (await reg.pushManager.getSubscription())?.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    } catch (e) {
      console.error(e);
      throw new Error("This browser couldn't turn notifications on. Try again, or use Chrome.");
    }
    try {
      const { keys } = sub.toJSON();
      const r = await api("PUT", "push", { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth });
      setAmounts(r.amounts); setState("on");
    } catch (e) { await sub.unsubscribe(); throw e; }
  }, [key]);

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

  return { state, amounts, turnOn, turnOff, showAmounts };
}
