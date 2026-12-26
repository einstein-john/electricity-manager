// Reads a Kıb-Tek prepaid account from the public "Pratik Ödeme" page (online.kibtek.com).
// The site has no public API: posting the account number returns a redirect to /payment,
// whose server-rendered page embeds the account as JSON in <script id="__NEXT_DATA__">.

const BASE = "https://online.kibtek.com";
const UA = "Mozilla/5.0 (compatible; electricity-monitor/1.0)";

// Kıb-Tek sometimes answers without the account (seen at night from Cloudflare's cron
// locations), so try a few times with a fresh session before giving up.
export async function fetchAccount(accountNumber, { attempts = 3, delays = [4000, 10000] } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchOnce(accountNumber);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delays[i] ?? delays[delays.length - 1]));
    }
  }
  throw new Error(`${lastErr.message} (after ${attempts} tries)`);
}

async function fetchOnce(accountNumber) {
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

  const account = parseAccountPage(html);
  // Kıb-Tek has been seen returning a page for a different account; never accept that.
  if (normAcc(account.accountNumber) !== normAcc(accNo)) {
    throw new Error(`Kıb-Tek returned a different account's page (asked for ${accNo})`);
  }
  return account;
}

const normAcc = (n) => String(n ?? "").replace(/^\*/, "").replace(/^0+/, "").trim();

export function parseAccountPage(html) {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Could not find account data on the Kıb-Tek page (site layout may have changed)");
  const data = JSON.parse(m[1]);
  const acc = data?.props?.pageProps?.account;
  if (!acc || acc.dPrepaidBalance === undefined) {
    const props = data?.props?.pageProps || {};
    const hint = Object.keys(props).length ? ` [page: ${data.page || "?"}, ${JSON.stringify(props).slice(0, 120)}]` : ` [page: ${data.page || "?"}]`;
    throw new Error(`Kıb-Tek page has no prepaid account data${hint}`);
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
