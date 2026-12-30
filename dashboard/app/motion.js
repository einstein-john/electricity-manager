"use client";

// The app's motion. One idea runs through it: a short line of current moves while the app is working.
// The movement itself is in globals.css ("Motion"); this file only says when. With the device's
// Reduce Motion setting on, nothing here moves anything.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { t } from "../lib/i18n.js";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const root = () => document.documentElement;

// Which kind of screen is showing: the first wait, a full page with the logo on top, or the tabs.
export const where = () => (document.querySelector(".opening") ? "opening" : document.querySelector(".gate") ? "gate" : "app");

let moves = 0;
// Changes the screen with a transition. `fn` sets the React state; `move` picks the styles:
//   open: the logo becomes the Now tab     close: the other way round
//   start: the first wait ends in the app  gate: it ends in a full page instead
//   step, back, sent: from one full page to the next
//   meter: another meter's figures, under the picker, which stays where it is
// Browsers without view transitions just change the screen.
export async function change(fn, move) {
  const from = where();
  if (still() || (move === "open" && from === "app")) { fn(); return; }
  const id = ++moves;
  // Set only once the old screen has been captured, or its content would already be hidden.
  const show = () => { delete root().dataset.leaving; root().dataset.move = move; flushSync(fn); };
  const end = () => { if (id === moves) delete root().dataset.move; };
  // The new screen's own movement (figures counting up) lasts longer than the transition.
  const done = () => setTimeout(end, 1300);
  if (!document.startViewTransition || move === "meter") { show(); done(); return; }
  if (move === "open") root().dataset.leaving = ""; // the envelope is the bolt again before it travels
  const vt = document.startViewTransition(() => {
    show();
    if (["open", "start", "gate", "close"].includes(move) && where() === from) { vt.skipTransition(); end(); }
  });
  vt.ready.catch(() => {}); // skipped, for example because the page is in the background
  vt.finished.then(done, done);
  await vt.updateCallbackDone;
}

// The button being pressed right now, so that useAction can show the line on it without every form
// having to say which button is busy. It's forgotten straight after, so work that no button started
// (loading a list, coming back from Telegram) marks nothing.
let pressed = null;
if (typeof document !== "undefined") {
  document.addEventListener("click", (e) => { // sending a form with Enter also clicks its button
    pressed = e.target.closest?.("button") || null;
    setTimeout(() => { pressed = null; });
  }, true);
}
export function markBusy() {
  const el = pressed;
  el?.setAttribute("data-busy", "");
  return () => el?.removeAttribute("data-busy");
}

// A figure that counts to its new value. It starts from zero only when the app has just opened.
export function useCount(value) {
  const [shown, setShown] = useState(() => (value !== null && ["open", "start"].includes(root().dataset.move) ? 0 : value));
  const now = useRef(shown);
  useEffect(() => {
    const from = now.current;
    const put = (n) => { now.current = n; setShown(n); };
    if (from === value) return;
    if (from === null || value === null || still()) { put(value); return; }
    const start = performance.now(), ms = from === 0 ? 1000 : 700;
    let frame = requestAnimationFrame(function tick(time) {
      const p = Math.min(1, Math.max(0, (time - start) / ms));
      put(p === 1 ? value : from + (value - from) * (1 - (1 - p) ** 4));
      if (p < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}

// True for a moment after `flash()`.
export function useFlash(ms = 1800) {
  const [on, setOn] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  return [on, () => { setOn(true); clearTimeout(timer.current); timer.current = setTimeout(() => setOn(false), ms); }];
}

const BOLT = "M13 2 4 14h7l-1 8 9-12h-7z";
export function Opening() {
  const [arrived, setArrived] = useState(false);
  // Coming from the emailed link: the logo goes on to the Now tab, as it does after typing the code.
  useEffect(() => { try { if (sessionStorage.arrived) { setArrived(true); delete sessionStorage.arrived; } } catch {} }, []);
  return (
    <div className={`opening ${arrived ? "arrived" : ""}`}>
      <div className="pin-logo" aria-hidden="true">
        <svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor"><path opacity=".35" d={BOLT} /><path className="charge" d={BOLT} /></svg>
      </div>
      <p>{t("Loading…")}</p>
    </div>
  );
}

export const Tick = ({ size = 34 }) => <svg className="tick" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path pathLength="1" d="m5 12.5 4.5 4.5L19 7.5" /></svg>;

// One line for when an answer takes long.
export function Slow({ busy, children }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(timer);
  }, [busy]);
  return <p className="fb-note" role="status">{slow && children}</p>;
}

// Holds the place of a list that is still loading.
export const Placeholder = () => <div aria-hidden="true">{[80, 66].map((w) => <div className="item" key={w}><div className="grow"><i className="sk" style={{ width: `${w}%` }} /><i className="sk" /></div></div>)}</div>;
