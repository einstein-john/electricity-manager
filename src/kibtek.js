// Reads a Kıb-Tek prepaid or postpaid account from the public "Pratik Ödeme" page (online.kibtek.com).
// The site has no public API: posting the account number returns a redirect to /payment,
// whose server-rendered page embeds the account as JSON in <script id="__NEXT_DATA__">.

const BASE = "https://online.kibtek.com";
const UA = "Mozilla/5.0 (compatible; electricity-monitor/1.0)";

// Kıb-Tek sometimes answers without the account (seen at night from Cloudflare's cron
// locations), so try a few times with a fresh session before giving up.
export async function fetchAccount(accountNumber, { type = "prepaid", attempts = 3, delays = [4000, 10000] } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchOnce(accountNumber, type);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delays[i] ?? delays[delays.length - 1]));
    }
  }
  throw new Error(`${lastErr.message} (after ${attempts} tries)`);
}

async function fetchOnce(accountNumber, type) {
  const accNo = String(accountNumber).replace(/^\*/, "").trim();
  const post = await fetch(`${BASE}/?lang=en&t=${type}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": UA,
      origin: BASE,
      referer: `${BASE}/?lang=en&t=${type}`,
    },
    body: new URLSearchParams({ sAccNo: accNo }).toString(),
  });

  let html;
  if (post.status >= 300 && post.status < 400) {
    const location = new URL(post.headers.get("location") || `/payment?lang=en&t=${type}`, BASE);
    if (!location.pathname.startsWith("/payment")) {
      throw new Error(`Kıb-Tek did not accept account ${accNo} (redirected to ${location.pathname})`);
    }
    const cookies = getSetCookies(post.headers)
      .map((c) => c.split(";")[0])
      .join("; ");
    const page = await fetch(location.toString(), {
      headers: { "user-agent": UA, referer: `${BASE}/?lang=en&t=${type}`, ...(cookies ? { cookie: cookies } : {}) },
    });
    if (!page.ok) throw new Error(`Kıb-Tek payment page returned HTTP ${page.status}`);
    html = await page.text();
  } else if (post.ok) {
    html = await post.text();
  } else {
    throw new Error(`Kıb-Tek returned HTTP ${post.status}`);
  }

  const account = type === "postpaid" ? parsePostpaidPage(html) : parseAccountPage(html);
  // Kıb-Tek has been seen returning a page for a different account; never accept that.
  if (normAcc(account.accountNumber) !== normAcc(accNo)) {
    throw new Error(`Kıb-Tek returned a different account's page (asked for ${accNo})`);
  }
  return account;
}

const normAcc = (n) => String(n ?? "").replace(/^\*/, "").replace(/^0+/, "").trim();

function pageData(html) {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("Could not find account data on the Kıb-Tek page (site layout may have changed)");
  return JSON.parse(m[1]);
}

export function parseAccountPage(html) {
  const data = pageData(html);
  const acc = data?.props?.pageProps?.account;
  if (!acc || acc.dPrepaidBalance === undefined) {
    const props = data?.props?.pageProps || {};
    // Names only, never values: this message is saved and shown, and the page can hold a name and address.
    const hint = Object.keys(props).length ? ` [page: ${data.page || "?"}, sent: ${Object.keys(props).join(", ")}]` : ` [page: ${data.page || "?"}]`;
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

// Postpaid pages have no balance. Kıb-Tek's own page only reads `account` and an optional `amount`
// (its "Amount" box), so `due` is null when there's no amount. The one real postpaid account checked
// so far (December 2026) had no `amount`. `fields` lists the names the page sent, never the values.
export function parsePostpaidPage(html) {
  const props = pageData(html)?.props?.pageProps || {};
  const acc = props.account;
  if (!acc) {
    if (props.restricted) throw new Error("Kıb-Tek has closed this account to online payment; contact your district office");
    if (props.sAccNoError) throw new Error("Kıb-Tek has no postpaid account with this number.");
    throw new Error(`Kıb-Tek page has no postpaid account data [sent: ${Object.keys(props).join(", ") || "nothing"}]`); // names only, never values
  }
  if (acc.sPrepaid) throw new Error("Kıb-Tek says this account is prepaid.");
  return {
    accountNumber: acc.sAccNo,
    prepaid: false,
    active: acc.sCounterStatus === undefined || acc.sCounterStatus === null ? null : Number(acc.sCounterStatus) === 1,
    due: parseAmount(props.amount),
    fields: [...Object.keys(props), ...Object.keys(acc).map((k) => `account.${k}`)],
  };
}

// "675", "675.5" or "675,50"; anything else is unknown rather than guessed.
function parseAmount(v) {
  const s = String(v ?? "").trim();
  return /^\d+([.,]\d+)?$/.test(s) ? round2(parseFloat(s.replace(",", "."))) : null;
}

function getSetCookies(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const raw = headers.get("set-cookie");
  return raw ? raw.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

export const round2 = (n) => Math.round(n * 100) / 100;
