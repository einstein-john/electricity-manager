"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { derive, months } from "../lib/derive.js";
import { lang, t } from "../lib/i18n.js";
import Now from "./Now.js";
import History from "./History.js";
import { PostpaidNow, PostpaidHistory } from "./postpaid.js";
import Settings, { PAGES } from "./Settings.js";
import Feedback from "./Feedback.js";
import { DeleteAccount, SignIn, MeterForm } from "./account.js";
import Limit from "./Limit.js";
import { Join, SharedLine, currentMeter, invitation } from "./Apartment.js";
import { MeterPicker, chosenMeter } from "./meters.js";
import { api } from "./api.js";
import { Opening, Tick, change, useFlash, where } from "./motion.js";
import { trackScreen } from "./analytics.js";
import { dropSubscription, forgetDevice, usePush } from "./push.js";

export default function Page() {
  const [tab, setTab] = useState("now");
  const [page, setPage] = useState(null); // the page open inside Settings
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [limit, setLimit] = useState(null); // "day" or "hosting" when the app can't load because of a hosting limit
  const [loading, setLoading] = useState(false);
  const [dark, setDark] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [adding, setAdding] = useState(false); // adding another meter
  const [reporting, setReporting] = useState(false); // writing a bug report or feature request
  const [deleting, setDeleting] = useState(false); // about to delete the account
  const [invited, setInvited] = useState(null); // the code of an invitation to answer
  const [deleted, setDeleted] = useState(false); // just did

  // Loads one meter: the one asked for, or else the one shown last. If a newer load has started in the
  // meantime, its answer counts and this one is dropped.
  const latest = useRef(0);
  const load = useCallback(async (meter) => {
    const run = ++latest.current;
    setLoading(true);
    try {
      const id = typeof meter === "string" ? meter : chosenMeter.get();
      const got = await api("GET", id ? `data?meter=${encodeURIComponent(id)}` : "data");
      if (run !== latest.current) return true;
      chosenMeter.set(got.meter);
      // The account has another language saved (chosen on another device). The answer above also set it here.
      if (got.user.lang && got.user.lang !== lang()) { location.reload(); return true; }
      const show = () => { setData(got); setLimit(null); setSignedOut(false); setDeleted(false); setError(null); };
      const from = where();
      if (from === "app") { if (typeof meter === "string") await change(show, "meter"); else show(); }
      else await change(show, !got.account ? "step" : from === "gate" || document.querySelector(".arrived") ? "open" : "start");
      return true;
    } catch (e) {
      if (run !== latest.current) return;
      const out = e.status === 401, from = where();
      const show = () => { setLimit(e.limit || null); if (out) { setSignedOut(true); setData(null); setError(null); } else setError(e.message); };
      if (out || (e.limit && from === "opening")) await change(show, from === "app" ? "close" : "gate"); else show();
    }
    finally { if (run === latest.current) setLoading(false); }
  }, []);

  useEffect(() => {
    setInvited(invitation.get());
    // A notification opens the meter it's about.
    load(new URLSearchParams(location.search).get("meter") || undefined);
    if (location.search) history.replaceState(null, "", location.pathname + location.hash);
    setDark(document.documentElement.dataset.theme === "dark");
    // Shows its own page when Vercel has paused the app and nothing can be loaded (public/sw.js).
    navigator.serviceWorker?.register("/sw.js").catch(() => {});
    try { localStorage.lang = lang(); } catch {} // for that page: it can't read the cookie
    const show = () => {
      setReporting(false);
      const [h, inside] = (location.hash === "#alerts" ? "settings" : location.hash.slice(1)).split("/"); // Settings was called Alerts: old links still open it
      if (["now", "history", "settings"].includes(h)) { setTab(h); setPage(h === "settings" && PAGES.includes(inside) ? inside : null); }
    };
    show();
    window.addEventListener("popstate", show); // the phone's or browser's own Back
    return () => window.removeEventListener("popstate", show);
  }, [load]);
  // A page inside Settings is a step in the browser's history, so Back closes it. Tabs aren't.
  const openPage = (p) => { setTab("settings"); setPage(p); history.pushState({ inside: true }, "", `#settings/${p}`); window.scrollTo(0, 0); };
  const closePage = () => { if (history.state?.inside) history.back(); else go("settings"); };
  // The bug report form is a step too, so Back closes it instead of leaving the app.
  const openReport = () => { setReporting(true); history.pushState({ report: true }, ""); window.scrollTo(0, 0); };
  const closeReport = () => { if (history.state?.report) history.back(); else setReporting(false); };
  const go = (t) => { setTab(t); setPage(null); history.replaceState(null, "", `#${t}`); window.scrollTo(0, 0); };

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    window.setTheme(next); // from layout.js
    try { localStorage.theme = next ? "dark" : "light"; } catch {}
  };

  const d = useMemo(() => (data?.account ? derive(data, Date.now(), { payments: data.corrections?.payments || [], chargeAt: data.corrections?.chargeAt || [] }) : null), [data]);
  const perMonth = useMemo(() => (data?.account && data.type !== "postpaid" ? months(data, Date.now(), { chargeAt: data.corrections?.chargeAt || [] }) : []), [data]);
  const push = usePush(data?.pushKey, data?.user?.email);
  const postpaid = data?.type === "postpaid";
  const theme = <ThemeBtn dark={dark} onClick={toggleTheme} />;
  const refresh = <RefreshBtn loading={loading} failed={Boolean(error)} onClick={load} />;

  const leave = () => {
    latest.current++; setLoading(false); // an answer still on its way belongs to who just left
    setLimit(null); chosenMeter.set(null); setSignedOut(true); setData(null); setError(null); setAdding(false); setReporting(false); setDeleting(false); go("now");
  };
  const signOut = async () => {
    try { await api("POST", "logout", {}); } catch (e) { setError(e.message); return; }
    await dropSubscription();
    await change(() => { setDeleted(false); leave(); }, "close");
  };
  const deleteAccount = async (shared) => {
    try { await api("DELETE", "account", { shared }); } catch (e) { if (e.status === 401) { await change(leave, "step"); return; } throw e; }
    await forgetDevice();
    await change(() => { setDeleted(true); leave(); }, "step");
  };

  const answered = () => { invitation.set(null); setInvited(null); };
  // Joined: that apartment is shown.
  const joined = async (id) => { if (!(await load(id))) throw new Error(t("VoltWise can't be reached right now. Try again in a minute.")); await change(() => { answered(); setAdding(false); go("now"); }, "open"); };
  const openInvitation = (code) => { invitation.set(code); setInvited(code); window.scrollTo(0, 0); };

  const screen = limit && !data ? `limit-${limit}` : signedOut ? "sign-in" : deleting ? "delete-account" : reporting ? "feedback" : !data ? null : invited ? "join" : !data.account || adding ? "electricity-number" : tab === "settings" && page ? `settings-${page}` : tab;
  useEffect(() => { if (screen) trackScreen(screen); }, [screen]);

  if (limit && !data) return <Limit kind={limit} busy={loading} onRetry={load} />;
  if (signedOut) return <SignIn onDone={load} deleted={deleted} invited={Boolean(invited)} />;
  const report = data?.feedback ? openReport : null; // null until GitHub is set up
  const askDelete = data?.user && !data.user.owner ? () => { setDeleting(true); window.scrollTo(0, 0); } : null;
  if (deleting) return <DeleteAccount user={data?.user} data={data} onDelete={deleteAccount} onCancel={() => setDeleting(false)} />;
  if (reporting) return <Feedback onClose={closeReport} />;
  if (data && invited) return <Join code={invited} email={data.user.email} onJoined={joined} onClose={answered} />;
  if (data && (!data.account || adding)) {
    return <MeterForm code={adding === "code"} another={Boolean(data.account)} onDone={async (id) => { await load(id); await change(() => { setAdding(false); go("now"); }, "open"); }}
      onCancel={data.account ? () => setAdding(false) : null} onSignOut={data.account ? null : signOut} onDelete={data.account ? null : askDelete} onReport={report} onInvitation={data.maxPeople ? openInvitation : null} />;
  }

  const people = <SharedLine meter={data && currentMeter(data)} onOpen={() => openPage("apartment")} />;
  return (
    <>
      <main className="app">
        {error && <div className="err-box">{t("Couldn't load data: {error}", { error })}</div>}
        {!d && !error && <Opening />}
        {d && !(tab === "settings" && (!page || page === "account")) && <MeterPicker data={data} loading={loading} onPick={load} />}
        {d && tab === "now" && !postpaid && <Now key={data.meter} d={d} data={data} theme={theme} refresh={refresh} />}
        {d && tab === "now" && postpaid && <PostpaidNow data={data} tz={d.tz} theme={theme} refresh={refresh} />}
        {d && tab === "history" && !postpaid && <History key={data.meter} d={d} months={perMonth} theme={theme} people={people} />}
        {d && tab === "history" && postpaid && <PostpaidHistory data={data} tz={d.tz} theme={theme} people={people} />}
        {d && tab === "settings" && <Settings key={data.meter} page={page} onOpen={openPage} onBack={closePage} d={d} data={data} push={push} theme={theme} onChanged={load} onLeft={async () => { go("now"); await load(); }} onAddMeter={(how) => { setAdding(how || true); window.scrollTo(0, 0); }} onSignOut={signOut} onDelete={askDelete} onReport={report} />}
      </main>
      <nav className="nav"><div className="nav-in">
        <NavBtn id="now" tab={tab} setTab={go} label={t("Now")} icon={<Bolt />} />
        <NavBtn id="history" tab={tab} setTab={go} label={t("History")} icon={<Bars />} />
        <NavBtn id="settings" tab={tab} setTab={go} label={t("Settings")} icon={<Gear />} />
      </div></nav>
    </>
  );
}

function NavBtn({ id, tab, setTab, label, icon }) {
  return <button className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{icon}<span>{label}</span></button>;
}
// Ends as a tick when the person asked for the refresh and it worked.
function RefreshBtn({ loading, failed, onClick }) {
  const asked = useRef(false);
  const [done, flash] = useFlash(1500);
  useEffect(() => { if (!loading && asked.current) { asked.current = false; if (!failed) flash(); } }, [loading]);
  return <button className={`icon-btn ${loading ? "spin" : ""}`} onClick={() => { asked.current = true; onClick(); }} aria-label={t("Refresh")}>{done && !loading ? <Tick size={24} /> : <Refresh />}</button>;
}
function ThemeBtn({ dark, onClick }) {
  return <button className="icon-btn" onClick={onClick} aria-label={t("Toggle dark mode")}>{dark ? <Sun /> : <Moon />}</button>;
}

// Icons (inline SVG, no icon library)
const S = (p) => <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p} />;
const Bolt = () => <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>;
const Bars = () => <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="10" width="4" height="10" rx="1.5" /><rect x="10" y="5" width="4" height="15" rx="1.5" /><rect x="16" y="8" width="4" height="12" rx="1.5" /></svg>;
const Gear = () => <S width="26" height="26"><circle cx="12" cy="12" r="3" /><path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.6a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.6a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2Z" /></S>;
const Refresh = () => <S><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" /><path d="M3 21v-5h5" /></S>;
const Moon = () => <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" /></svg>;
const Sun = () => <S><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></S>;
