<div align="center">

<img src="dashboard/app/icon.svg" alt="VoltWise logo" width="76" height="76" />

# VoltWise

**Multi-user Kıb-Tek electricity monitor, PWA dashboard, and alert engine for Northern Cyprus.**

Track prepaid balances, daily spend, estimated days left, and postpaid bills across multiple households—with Web Push, email, and Telegram alerts running on Cloudflare Workers and Vercel.

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white)](https://workers.cloudflare.com/)
[![Cloudflare D1](https://img.shields.io/badge/Cloudflare_D1-SQLite-F38020?style=flat-square&logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/d1/)
[![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![PWA & Web Push](https://img.shields.io/badge/PWA-Web_Push_(RFC_8291)-FF5A1F?style=flat-square)](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)
[![Zero Worker Deps](https://img.shields.io/badge/Worker_Dependencies-0-10B981?style=flat-square)](#architecture)

[Features](#features) · [Architecture](#architecture) · [How It Works](#how-it-works) · [Local Development](#local-development) · [Deployment](#deployment--configuration) · [Maintenance API](#maintenance-api)

</div>

---

## Overview

**VoltWise** follows [Kıb-Tek](https://online.kibtek.com) prepaid and postpaid electricity meters for multiple people from a single hosted deployment. Each person signs in with a passwordless email link or 6-digit code, links up to five meters, and gets a private mobile-first dashboard (**Now**, **History**, and **Alerts**) plus timely notifications before power runs out or a bill goes overdue.

VoltWise reads the same public *"Pratik Ödeme"* / *"Ön Ödemeli İşlemler"* page on `online.kibtek.com`—no Kıb-Tek account credentials required.

<details>
<summary><strong>Preview: sample prepaid electricity report</strong></summary>

```text
⚡ Electricity report, Mon 21 Dec, 15:00
Account 00123456 (active)

Balance: 250.75 TL
Used in the last hour: 1.84 TL
Used in the last 24 h: 38.10 TL
At this rate it lasts about 9 days 18 h

Warning limit: 400.00 TL
```

</details>

---

## Features

### Meter Tracking (Prepaid & Postpaid)
- **Several meters per person** — Follow up to five (your own, a parent's, a tenant's), give each a name and its own warning level, and switch between them at the top of every screen. With more than one, alerts say which meter they're about.
- **Shared apartments** — Up to six people can follow one meter together: the same history, and alerts for everyone, each in their own language and way. See [Shared Apartments](#shared-apartments).
- **Automatic meter detection** — Searches both Kıb-Tek prepaid and postpaid sections when a number is added, so users don't need to specify how they pay.
- **Prepaid balance & burn-rate insights** — Tracks every reading for 35 days and every balance change for about two years (for month-by-month averages), calculates daily TL spend and top-ups, estimates remaining days at current usage, and links straight to Kıb-Tek's payment page with the meter number pre-filled.
- **Postpaid bill inference** — Detects new bills (amount increases), payments (amount decreases, applied oldest-bill first), 30-day payment windows, 5-day due reminders, overdue totals against Kıb-Tek's 675 TL cut-off rule, and meter cut/restore events.

### Installable PWA Dashboard (`dashboard/`)
- **Three focused views:**
  - **Now** — Current balance (or amount due), visual threshold bar, estimated days remaining, yesterday vs. usual daily spend, last 7 days chart, and one-tap top-up.
  - **History** — Daily averages, weekly, monthly and yearly bar charts, top-ups, and expandable spending/payment breakdown.
  - **Settings** — A short list that opens four pages. *Notifications*: low-balance threshold with days-left warnings, this device's notifications, Telegram. *Reports*: send one now, daily report. *Apartment*: who shares the meter, invitations, leaving. *Account*: meters, language, and owner invite management. Deleting the account comes last. The feedback form opens from the list too. It was called Alerts before, so `/#alerts` still opens it.
- **Introduction before sign-in** — What the app does, the real Now screen with made-up numbers (`dashboard/lib/sample.js`) and a short privacy note. Keep that note (`dashboard/app/Intro.js`) true when what the app stores changes.
- **English & Turkish** — Follows the phone's language until someone picks one, on the sign-in screen or under Settings. The choice is saved with their account and used for alerts, emails and Telegram too. See [Languages](#languages).
- **Light & dark mode** with zero external UI or icon libraries—built on Next.js 15, React 19, and inline SVGs.

### Multi-Channel Alerts
- **Native Web Push (Android, iOS 16.4+ Home Screen, Desktop)** — Implemented from scratch in `src/push.js` using Web Crypto (VAPID RFC 8292 + `aes128gcm` RFC 8188/8291) with auto-generated keys stored in D1. Supports up to 5 devices per person and hides TL amounts on the lock screen unless explicitly opted in.
- **Email alerts via Resend** — Passwordless sign-in emails, low-balance/bill alerts, and on-demand reports.
- **Your own Telegram bot** — Anyone can connect a bot under Settings by pasting its BotFather token; pressing Start in the bot finds the chat ID. Alerts then come from that bot instead of by email, with email as the fallback if the bot stops working. A report every 6 hours is optional.
- **Owner Telegram bot** — Scheduled report once a day (9 AM local by default), error notifications, and instant alerts when users submit bug reports or feature requests.

### Privacy & Security by Default
- **Passwordless auth** — One-time magic links (protected against email-scanner pre-fetching via `/signin`) paired with a 6-digit code for iOS/Android Home Screen PWAs. Only SHA-256 hashes of tokens, codes, and 90-day `HttpOnly; Secure; SameSite=Strict` sessions are stored.
- **Flexible access control** — Run in open signup (`SIGNUP = "open"`) or invite-only (`SIGNUP = "invite"`) mode with an owner-managed guest list.
- **Account deletion** — Anyone but the owner can delete their account under Settings (or before adding a number), after confirming on a separate page. An apartment they manage goes to someone else in it, or stops for everyone, as they choose. `deleteUser` in `src/store.js` removes everything tied to them in one transaction; **a new table with people's data must be added there**. Only two anonymous traces stay, for the abuse limits: sign-in requests (IP address, cleared after a day) and feedback issue numbers. Cloudflare's own D1 backups (Time Travel) keep earlier states for a limited time.
- **Meter & feedback privacy** — Never displays Kıb-Tek customer names or addresses; caps meter lookups at 5/day per user; automatically redacts emails, account numbers, and phone/long numbers before turning in-app feedback into GitHub issues.

---

## Architecture

The browser never talks directly to Kıb-Tek or the Cloudflare Worker. The Next.js dashboard acts as a server-side proxy (`/api/*`) authenticating to the Worker (`/app/*`) with a shared secret (`TRIGGER_TOKEN`) while passing the user's session cookie privately.

```mermaid
flowchart LR
    Browser["Browser / Installed PWA"] -->|"Session cookie (vw_sid)"| Dashboard["Next.js Dashboard (Vercel)"]
    Dashboard -->|"Bearer TRIGGER_TOKEN + x-session"| Worker["Cloudflare Worker (src/)"]
    Cron["Cron Trigger (*/5 * * * *)"] --> Worker

    Worker <--> D1[("Cloudflare D1 (voltwise)")]
    Worker -->|"Pratik Odeme HTML"| Kibtek["online.kibtek.com"]
    Worker -->|"Sign-in & Alerts"| Resend["Resend Email API"]
    Worker -->|"Encrypted RFC 8291"| Push["FCM / APNs / Mozilla / WNS"]
    Worker -->|"Reports & Alerts"| Telegram["Telegram Bot API"]
    Worker -->|"Redacted Issues"| GitHub["GitHub Issues API"]
```

### Repository Structure

```text
electricity-manager/
├── src/                    # Cloudflare Worker (zero runtime dependencies)
│   ├── index.js            # Fetch router, rate limiter, scheduled cron, maintenance API
│   ├── app.js              # Authenticated /app/* API consumed by the dashboard
│   ├── apartment.js        # Shared apartments: invitations, joining, leaving, handing over
│   ├── meter.js            # Due-meter batching, readings, report & alert orchestration
│   ├── kibtek.js           # Kıb-Tek HTML scraper & __NEXT_DATA__ parser (prepaid + postpaid)
│   ├── report.js           # Prepaid usage, top-up, and burn-rate calculations
│   ├── postpaid.js         # Postpaid bill/payment inference and alert rules
│   ├── push.js             # Zero-dependency Web Push (VAPID + aes128gcm)
│   ├── notify.js           # Resend email, Telegram, and push delivery router
│   ├── telegram.js         # Telegram sending and each person's own bot
│   ├── feedback.js         # PII-redacted bug report / feature request -> GitHub Issues
│   ├── store.js            # D1 queries & one-time legacy KV migration
│   └── util.js             # Crypto, hashing, validation, response helpers
├── dashboard/              # Next.js 15 PWA frontend (deployed on Vercel)
│   ├── app/                # Pages, tabs (Now, History, Settings, Feedback), /api/* BFF routes
│   ├── lib/                # Client-side metric derivation, session cookies, Worker client
│   └── public/             # Service Worker (sw.js), PWA icons, badge
├── migrations/             # Cloudflare D1 SQL schema migrations
│   ├── 0001_accounts.sql   # users, members, logins, sessions, meters, readings, lookups, meta
│   ├── 0002_feedback.sql   # In-app bug/feature report tracking
│   ├── 0003_push.sql       # Per-device Web Push subscriptions
│   ├── 0004_telegram.sql   # Each person's own Telegram bot (token encrypted)
│   ├── 0005_language.sql   # The language each person gets their messages in
│   ├── 0006_several_meters.sql # Several followed meters per person, with names
│   └── 0007_shared_apartments.sql # People sharing a meter, invitations, waiting messages
├── test/                   # Miniflare integration & unit tests (mocked external services)
└── wrangler.toml           # Worker bindings, cron schedule, rate limiter, and vars
```

---

## How It Works

### Polling & Free-Tier Budget
Cloudflare Workers' free plan allows 50 external subrequests per invocation. The cron runs every **5 minutes** and claims up to **4 due meters** per run (`BATCH = 4` in `src/meter.js`), reading roughly **48 meters per hour**. A run takes at most one meter per person, so someone with several can't hold up the others. Each meter is polled about once an hour (or retried after 20 minutes if Kıb-Tek fails to respond). If more than 48 active meters exist, polling intervals gracefully stretch without hitting platform limits.

Only the manager of a shared meter is told in the run that reads it. Messages to the others go into the `outbox` table and are sent with the requests that run or the next ones have left, up to 3 at a time; a run that starts with waiting messages reads fewer meters. One that fails is tried again every 15 minutes, up to 5 times, and dropped after 12 hours.

### Shared Apartments
- An apartment is a meter with people in `meter_people`. `meters.user_id` is its **manager**, whoever shared it first. It counts as one of each person's five meters.
- **Anyone in it can invite**, with a link (`/join#CODE`) or the code. It works once, for 3 days; only its hash is stored. The person confirms on a page that says what is shared, and everyone in the apartment is told.
- **Only the manager** can remove people, rename it, change its warning level or hand it over, and sees the others' emails. Everyone else sees names. The Worker checks this on every call (`src/apartment.js`).
- Leaving or being removed ends access and alerts at once. The history stays with the apartment. A manager who leaves or deletes their account says who takes over, or stops it for everyone.
- Someone who already followed the number by themselves has theirs paused while they're in, and gets it back when they leave. If they become the manager, their older readings are added to the shared history.
- With `SIGNUP = "invite"`, someone invited to an apartment also has to be on the owner's guest list to sign in.

### Postpaid Accounts
> [!NOTE]
> Kıb-Tek's public page exposes far less detail for postpaid accounts than for prepaid ones: only the meter's active state and, at most, a single total amount due.
>
> **Kıb-Tek may omit the amount entirely** (observed on real postpaid accounts in December 2026). When no amount is returned, VoltWise displays the amount as unknown (never `0 TL`) and monitors power cuts only; bill tracking activates automatically if an amount appears. Owner postpaid accounts can inspect the raw property names Kıb-Tek returned via `GET /status` (`fields`).

### Web Push Details
- **Zero setup:** On first use, the Worker generates an ECDSA P-256 VAPID key pair and stores it in D1's `meta` table.
- **Warning:** Deleting the `vapid` row from `meta` invalidates all existing device subscriptions.
- **Delivery policy:** Push notifications are sent only for actionable alerts (low balance, about 3 days left, about 1 day left, new bill, payment, due reminder, overdue, power cut/restore) and when Kıb-Tek takes money off a prepaid balance—never for the routine daily report. Deductions land overnight, so they're announced at the first reading from `REPORT_HOUR` (9 AM) and never after 10 PM, unless they also bring a low-balance alert, which goes out at once and mentions them. Signing out removes the device's subscription. Adding a 6th device replaces the least-recently-seen device.
- **iOS / iPadOS:** Requires iOS 16.4+ and adding VoltWise to the Home Screen (step-by-step guidance is built into the Settings tab).

### Personal Telegram Bots
- A bot's username can't send messages, so people paste its token. It's stored encrypted (AES-GCM) with a key made from `TRIGGER_TOKEN` and never returned by the API. **Changing `TRIGGER_TOKEN` makes saved tokens unreadable**: alerts fall back to email and people have to set their bot up again.
- The chat ID comes from `getUpdates`, and only a private chat that sent the one-time code counts. A bot that another app already uses (webhook or polling) is refused.
- The owner can connect one too. It replaces the `TELEGRAM_BOT_TOKEN` bot for their reports; feedback messages stay on the built-in bot.

### Built-In Rate Limits & Abuse Protections

| Scope | Limit | Purpose |
|---|---|---|
| Worker HTTP (`LIMITER`) | 30 requests / 60 s per visitor | General API throttling (keyed by visitor IP on proxied calls) |
| Sign-in requests | 5 / hour per email · 15 / hour per IP | Prevents inbox bombing |
| Newcomer sign-in emails | 40 / day globally (addresses without accounts) | Protects Resend's 100/day free tier from starving existing users |
| Login link / 6-digit code | 15 min TTL · 1 use · max 5 code guesses | Prevents brute-forcing and replay |
| Shared apartment | 6 people, unused invitations included | Keeps the messages per reading bounded |
| Invitation codes tried | 30 / day per user | Prevents guessing one |
| Meters followed | 5 per user | Shares the reading budget fairly |
| Meter number lookups | 5 / day per user | Prevents enumerating other households' Kıb-Tek meters |
| Manual report sends | 1 every 5 min (`REPORT_COOLDOWN_SECONDS`) | Prevents accidental spam |
| In-app feedback issues | 5 / day per user · 30 / day globally | Prevents GitHub issue flooding |

---

### When a Hosting Limit Is Reached
| Limit | What people see | When it ends |
|---|---|---|
| Cloudflare free plan: requests (error 1027) or database rows for the day | A "Back at 02:00" screen, in their own time. If the app was already open, it keeps the last numbers and says why they can't be refreshed | By itself, at midnight UTC |
| Vercel plan: the whole app is paused (`DEPLOYMENT_DISABLED` or `DEPLOYMENT_PAUSED`) | A "VoltWise is paused" screen | When the owner resumes the project or upgrades; Vercel doesn't always resume it |

While Vercel has the app paused it answers with its own error page, and only Enterprise plans can change that page. So `public/sw.js`, which stays on the device after a first visit, shows ours instead. **Someone who has never opened VoltWise in that browser still sees Vercel's page.** Its text is a copy of `app/Limit.js`, and a test keeps the two equal.

### Languages
Text is written in English where it's used, and its Turkish is looked up by that English text:

```js
t("Left on the meter")                                  // on a screen
t("Enough for about {time}", { time })                  // with a value
rich("<b>Time to top up.</b> The balance is low.")      // with tags (dashboard/app/rich.js)
```

- **Screens:** add the Turkish to `dashboard/lib/tr.js`.
- **Alerts, emails and Telegram:** the Worker uses the same `t("…")`, made with `translator(user.lang)`; add the Turkish to `src/tr.js`.
- **Errors from the Worker:** keep `json({ error: "…" })` in plain English, or `fail(status, "… {n} …", { n })` with values. The dashboard translates them, so their Turkish goes in `dashboard/lib/tr.js`.

Text without Turkish shows in English, and the tests list it.

### Motion
While the app works, a short line of current moves. `dashboard/app/motion.js` says when, and the end of `globals.css` holds the movement.

- **Buttons:** anything run through `useAction` shows the line on the button that was pressed. New forms need nothing extra.
- **Changing screens:** `await change(() => setX(…), "step")`. The kinds are listed above `change`. Browsers without view transitions change the screen at once.
- **Reduce Motion:** with that device setting on, nothing moves. Keep new animations inside the same `prefers-reduced-motion` block.

---

## Local Development

### Prerequisites
- Node.js 20+
- npm

### 1. Run the Cloudflare Worker

```bash
npm install
cp .dev.vars.example .dev.vars          # Fill in local secrets
npx wrangler d1 migrations apply voltwise --local
npm run dev                             # Starts Wrangler with --test-scheduled
```

### 2. Run the Next.js Dashboard

```bash
cd dashboard
cp .env.example .env.local              # Point WORKER_URL to your local Worker (e.g. http://localhost:8787)
npm install
npm run dev                             # Starts at http://localhost:3000
```

### 3. Run Tests

Both the Worker and the dashboard have zero-mock-setup test suites using Node's built-in test runner:

```bash
# Worker tests (runs in Miniflare with a local D1 database; Kıb-Tek, Resend, GitHub & Telegram are mocked)
npm test

# Dashboard calculation & derivation tests
cd dashboard && npm test
```

---

## Deployment & Configuration

VoltWise is designed as a single shared instance: pushing to `main` deploys the Worker to **Cloudflare** and `dashboard/` to **Vercel**. Branch previews in `wrangler.toml` intentionally have empty bindings (`previews = {}`) so preview deployments cannot touch live D1 data or send notifications.

> [!IMPORTANT]
> Pushing to `main` does **not** run database migrations automatically. Whenever a file is added to `migrations/`, apply it before merging:
>
> ```bash
> npx wrangler d1 migrations apply voltwise --remote
> ```

### Worker Secrets (Cloudflare Dashboard or `npx wrangler secret put`)

| Secret | Required | Description |
|---|---|---|
| `TRIGGER_TOKEN` | Yes | Long random shared secret between the dashboard and the Worker |
| `RESEND_API_KEY` | Yes | Resend API key with sending access |
| `EMAIL_FROM` | Yes | Verified sender address, e.g. `VoltWise <login@your-domain.com>` |
| `OWNER_EMAIL` | Yes | Owner's sign-in email (receives scheduled reports, errors, and guest-list controls) |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token for the owner's Telegram reports and feedback alerts |
| `TELEGRAM_CHAT_ID` | Optional | Owner's Telegram chat ID |
| `REPORT_EMAIL_TO` | Optional | Comma-separated email(s) to also receive the owner's reports |
| `GITHUB_REPO` | Optional | Target repository for in-app bug/feature reports (`owner/name`) |
| `GITHUB_TOKEN` | Optional | Fine-grained PAT scoped to `GITHUB_REPO` with **Issues: Read and write** (feedback UI hides automatically if omitted) |

### Worker Variables (`wrangler.toml`)

| Variable | Default | Description |
|---|---|---|
| `SIGNUP` | `"open"` | `"open"` (anyone can sign up) or `"invite"` (only emails added by the owner under Settings → People) |
| `TIMEZONE` | `"Europe/Athens"` | Local timezone for Northern Cyprus (`UTC+2` winter / `UTC+3` summer) |
| `LOW_BALANCE_TL` | `"200"` | Initial owner warning threshold (TL) on first migration; all users customize theirs in-app |
| `REPORT_HOUR` | `"9"` | Local hour of the daily Telegram report (Kıb-Tek posts its update overnight) |
| `READ_EVERY_HOURS` | `"3"` | How often prepaid meters are read (local 00/03/06/09 …); postpaid stays hourly |
| `REPORT_COOLDOWN_SECONDS` | `"300"` | Minimum seconds between manual "Send a report now" requests |
| `PUSH_CONTACT` | Repo URL | `mailto:` or `https:` contact URI required by Web Push services (VAPID `sub`) |

### Dashboard Environment Variables (Vercel / `dashboard/.env.local`)

| Variable | Description |
|---|---|
| `WORKER_URL` | Deployed Cloudflare Worker URL (no trailing slash) |
| `TRIGGER_TOKEN` | Same shared secret configured on the Worker (server-side only) |
| `TIMEZONE` | Timezone used for daily grouping (e.g. `Europe/Athens`) |
| `APP_URL` | Public URL of the dashboard used in sign-in links (optional on Vercel if system env vars are exposed) |

<details>
<summary><strong>Upgrading from the legacy single-meter KV version</strong></summary>

On its first run, the Worker automatically migrates the existing account number, reading history, status, and corrections from the legacy `READINGS` KV namespace into D1 under `OWNER_EMAIL`. The KV namespace is left intact as a read-only backup.

</details>

---

## Maintenance API

All maintenance endpoints operate on the **owner's first meter** (or another of theirs with `account=<number>` in the query) and require `Authorization: Bearer <TRIGGER_TOKEN>` (or `?token=<TRIGGER_TOKEN>`):

| Method & Path | Description |
|---|---|
| `GET /status` | Fetches a live reading from Kıb-Tek and returns JSON (no notification sent; includes `fields` for postpaid) |
| `GET /report` | Fetches a live reading and immediately sends a report via the owner's configured channels |
| `GET /history?hours=168` | Returns stored readings (up to 35 days / 840 h) and status without contacting Kıb-Tek |
| `POST /history/record` | Takes a live reading and records it in D1 without sending a message |
| `POST /history/remove?from=ISO&to=ISO` | Deletes erroneous readings within the given ISO timestamp range |
| `GET /corrections` | Reads manual payment / non-usage charge corrections |
| `PUT /corrections` | Updates corrections (`{ "payments": [{ "time", "paid", "cleared?", "note?" }], "chargeAt": [ISO] }`) |
| `GET /account` | Returns the owner's active electricity account number |

> [!CAUTION]
> Never commit real Kıb-Tek account numbers, balances, email addresses, or tokens to this repository. Keep all secrets in Cloudflare/Vercel environment settings and `.dev.vars` / `.env.local`.
