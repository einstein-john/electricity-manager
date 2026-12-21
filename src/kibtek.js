// Reads a Kıb-Tek prepaid account from the public "Pratik Ödeme" page (online.kibtek.com).
// The site has no public API: posting the account number returns a redirect to /payment,
// whose server-rendered page embeds the account as JSON in <script id="__NEXT_DATA__">.

const BASE = "https://online.kibtek.com";
const UA = "Mozilla/5.0 (compatible; electricity-monitor/1.0)";

export async function fetchAccount(accountNumber) {
  const accNo = String(accountNumber).replace(/^\*/, "").trim();
  const post = await fetch(`${BASE}/?lang=en&t=prepaid`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": UA,
      origin: BASE,
      referer: `${BASE}/?lang=en&t=prepaid`,
    },
    body: new URLSearchParams({ sAccNo: accNo }).toString(),
  });

  let html;
  if (post.status >= 300 && post.status < 400) {
    const location = new URL(post.headers.get("location") || "/payment?lang=en&t=prepaid", BASE);
    if (!location.pathname.startsWith("/payment")) {
      throw new Error(`Kıb-Tek did not accept account ${accNo} (redirected to ${location.pathname})`);
    }
    const cookies = getSetCookies(post.headers)
      .map((c) => c.split(";")[0])
      .join("; ");
    const page = await fetch(location.toString(), {
      headers: { "user-agent": UA, referer: `${BASE}/?lang=en&t=prepaid`, ...(cookies ? { cookie: cookies } : {}) },
    });
    if (!page.ok) throw new Error(`Kıb-Tek payment page returned HTTP ${page.status}`);
    html = await page.text();
  } else if (post.ok) {
    html = await post.text();
  } else {
    throw new Error(`Kıb-Tek returned HTTP ${post.status}`);
  }

  return parseAccountPage(html);
}

export function parseAccountPage(html) {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Could not find account data on the Kıb-Tek page (site layout may have changed)");
  const data = JSON.parse(m[1]);
  const acc = data?.props?.pageProps?.account;
  if (!acc || acc.dPrepaidBalance === undefined) {
    throw new Error("Kıb-Tek page has no prepaid account data (wrong account number?)");
  }
  return {
    accountNumber: acc.sAccNo,
    prepaid: Boolean(acc.sPrepaid),
    active: Number(acc.sCounterStatus) === 1,
    balance: round2(parseFloat(acc.dPrepaidBalance)),
    warningLimit: round2(parseFloat(acc.dPrepaidLimit)),
  };
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const raw = headers.get("set-cookie");
  return raw ? raw.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

export const round2 = (n) => Math.round(n * 100) / 100;
