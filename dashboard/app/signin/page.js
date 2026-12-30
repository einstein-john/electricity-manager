"use client";

// Where the emailed link lands. The token is in the part after #, which browsers never send to a
// server, and it's only used when the button is tapped: mail apps that open links to scan them
// would otherwise use it up.
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n.js";
import { api } from "../api.js";
import { useAction } from "../account.js";

export default function SignInLink() {
  const [token, setToken] = useState(undefined);
  const { busy, error, run } = useAction();
  useEffect(() => {
    const hash = location.hash.slice(1);
    setToken(/^[0-9a-f]{64}$/.test(hash) ? hash : null);
    history.replaceState(null, "", "/signin"); // keep it out of the browser's history
  }, []);
  if (token === undefined) return null;
  // A refused link is finished; any other failure (no connection, say) can be tried again.
  const go = () => run(async () => {
    try { await api("POST", "verify", { token }); } catch (e) { if (e.status === 401) setToken(null); throw e; }
    try { sessionStorage.arrived = "1"; } catch {} // the opening there continues from this page's logo
    location.replace("/");
  });
  return (
    <main className="app gate">
      <div className="pin-logo"><svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg></div>
      {token ? (
        <>
          <h1>{t("Sign in to VoltWise")}</h1>
          <p>{t("Tap the button to finish signing in on this device.")}</p>
          {error && <p className="form-err" role="alert">{error}</p>}
          <button className="primary" onClick={go} disabled={busy}>{busy ? t("Signing in…") : t("Sign in")}</button>
        </>
      ) : (
        <>
          <h1>{t("This link doesn't work")}</h1>
          <p>{error || t("Part of the link is missing. Open it again from the email.")}</p>
          <a className="primary" href="/">{t("Get a new link")}</a>
        </>
      )}
    </main>
  );
}
