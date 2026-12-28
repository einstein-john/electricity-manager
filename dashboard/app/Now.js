"use client";

// Now tab, in the same plain style as History: what's left, how long it lasts, and each day.
import { period, fmtWhen, ago } from "../lib/derive.js";
import { Days, tl, lasts } from "./parts.js";

// Opens Kıb-Tek's own payment page in a new tab with the number already entered. It's the same
// form their "Ön Ödemeli İşlemler" page sends; paying happens entirely on their site.
function TopUp({ account }) {
  return (
    <form method="post" action="https://online.kibtek.com/?lang=en&t=prepaid" target="_blank" rel="noopener">
      <input type="hidden" name="sAccNo" value={account} />
      <button className="primary">Top up on Kıb-Tek</button>
    </form>
  );
}

export default function Now({ d, data, theme, refresh }) {
  const st = data.status || {};
  const bal = d.latest?.balance ?? null;
  const [int, dec] = tl(bal ?? 0).split(".");
  const low = bal !== null && d.limit !== null && bal <= d.limit;
  const week = period(d, "week"); // Kıb-Tek updates once a day, so one bar per day
  const down = st.lastOk === false;

  return (
    <>
      <div className="top">
        <div className="status"><span className={`dot ${down ? "off" : ""}`} />{down ? "Meter unreachable" : "Meter active"}</div>
        <div className="icons">{refresh}{theme}</div>
      </div>

      <section className="balance hx-hero">
        <div className="label">Left on the meter</div>
        {bal === null ? <p className="hx-lead">No reading yet.</p> : (
          <>
            <div className="big">{int}<small>.{dec}</small><span className="unit">TL</span></div>
            {bal > 0 && week.avg > 0 && <p className="hx-lead">Enough for about {lasts(bal / week.avg)}</p>}
            <div className="track">
              <div className={`fill ${low ? "low" : ""}`} style={{ width: `${Math.max(0, d.fill) * 100}%` }} />
              {d.limitMark !== null && <div className="mark" style={{ left: `${d.limitMark * 100}%` }} />}
            </div>
            <p className="hx-left">
              {bal < 0 ? <><b>Money is owed.</b> Top up to clear it. The power can be cut.</>
                : low ? <><b>Time to top up.</b> The balance is at or below your {d.limit} TL warning level.</>
                  : d.limit !== null ? `You get a warning at ${d.limit} TL, the small mark on the line.` : null}
            </p>
          </>
        )}
        <TopUp account={data.account} />
      </section>

      {(st.lastError || down) && (
        <div className="now-problem" role="status">
          <b>The last check had a problem</b>
          <span>The balance above is from {fmtWhen(d.latest?.time, d.tz).replace(/^(Today|Yesterday)/, (w) => w.toLowerCase())}.</span>
          {st.lastError && <small>{st.lastError}</small>}
        </div>
      )}

      <div className="stats" style={{ "--cols": 2 }}>
        <div>
          <div className="label">Yesterday</div>
          <div className="v">{typeof d.yesterday === "number" ? <>{tl(d.yesterday)}<small> TL</small></> : d.yesterday === "unknown" ? "Can't tell" : "Not in yet"}</div>
        </div>
        <div>
          <div className="label">Usual day</div>
          <div className="v">{week.avg > 0 ? <>{tl(week.avg)}<small> TL</small></> : "–"}</div>
        </div>
      </div>

      <h2>Last 7 days</h2>
      <Days d={d} p={week} />
      <div className="updated">{ago(d.latest?.time)}</div>
    </>
  );
}
