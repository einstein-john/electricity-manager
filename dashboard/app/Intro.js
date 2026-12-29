"use client";

// What people see around the sign-in form before they have an account.
import { useMemo } from "react";
import { derive } from "../lib/derive.js";
import { sampleData } from "../lib/sample.js";
import Now from "./Now.js";

// The real Now screen with made-up numbers, so it always looks like the app does. It can't be
// used: `inert` keeps taps, the keyboard and screen readers out.
export function Sample() {
  const [data, d] = useMemo(() => { const s = sampleData(); return [s, derive(s)]; }, []);
  return (
    <figure className="wl-sample">
      <div className="wl-phone" inert><div className="wl-screen"><Now d={d} data={data} /></div></div>
      <figcaption>A sample screen with made-up numbers</figcaption>
    </figure>
  );
}

export function About() {
  return (
    <div className="wl-about">
      <h2>What it does</h2>
      <dl>
        <dt>Shows what's left</dt>
        <dd>Your balance, and about how many days it will last.</dd>
        <dt>Shows what each day costs</dt>
        <dd>Your spending day by day, for the last week and month.</dd>
        <dt>Warns you in time</dt>
        <dd>By email, phone notification or Telegram, before the balance runs out.</dd>
        <dt>Works with postpaid too</dt>
        <dd>It tells you about power cuts, and about new bills when Kıb-Tek shows the amount.</dd>
      </dl>
      <h2>Your privacy</h2>
      <ul>
        <li>We keep your email, your electricity number, its history and your alert settings. We never save your name or address.</li>
        <li>Other people who use VoltWise can't see your account.</li>
        <li>There are no ads. We count which screens and buttons are used, without your email, number or balance.</li>
        <li>You can delete your account in the app at any time.</li>
      </ul>
      <p className="fb-note">VoltWise is an independent app and isn't run by Kıb-Tek. It reads the balance from Kıb-Tek's public payment page.</p>
    </div>
  );
}
