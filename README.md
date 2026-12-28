# Electricity monitor (Kıb-Tek prepaid, Cloudflare Worker)

A small Cloudflare Worker that checks your Kıb-Tek prepaid electricity account every hour
and sends you a report: current balance, how much you used in the last hour and day,
top-ups, roughly how long the balance will last, and a warning when you reach your limit.

It reads the same public page as https://online.kibtek.com → "Ön Ödemeli İşlemler"
(enter account number → balance). No login is needed. Set your account number privately with `PUT /account` (see Settings).

Example report:

```
⚡ Electricity report, Mon 21 Dec, 15:00
Account 00123456 (active)

Balance: 250.75 TL
Used in the last hour: 1.84 TL
Used in the last 24 h: 38.10 TL
At this rate it lasts about 9 days 18 h

Warning limit: 400.00 TL
```

## 1. Create a Telegram bot (2 minutes)

1. In Telegram, message **@BotFather**, send `/newbot`, follow the prompts. Copy the **bot token**.
2. Open your new bot and press **Start** (send it any message).
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser and copy `"chat":{"id": ...}`. That is your **chat id**.

(Prefer email? Use [Resend](https://resend.com): set `RESEND_API_KEY`, `REPORT_EMAIL_TO`, `REPORT_EMAIL_FROM`. You can use both.)

## 2. Deploy

```bash
npm install
npx wrangler login

# (KV namespace already created and set in wrangler.toml)
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put TRIGGER_TOKEN         # any long random string; turns on the URLs below

npm run deploy
```

## 3. Try it

- `https://electricity-manager.<you>.workers.dev/status?token=<TRIGGER_TOKEN>`: reads the meter, returns JSON, sends nothing.
- `https://electricity-manager.<you>.workers.dev/report?token=<TRIGGER_TOKEN>`: reads the meter and sends a report now.

- `.../history?token=<TRIGGER_TOKEN>&hours=168`: the stored hourly readings (up to 35 days) plus last-alert status as JSON.
  It only reads KV and never calls Kıb-Tek, so it's cheap; responses can be cached for 5 minutes.

Without `TRIGGER_TOKEN` these URLs are switched off. Every request is rate limited to
30 per minute per IP, `/report` can only be sent once every 5 minutes
(`REPORT_COOLDOWN_SECONDS`), and manual calls don't change the hourly usage history.

After that a reading is taken every hour and a Telegram report goes out every 6 hours
(00, 06, 12, 18 local; `REPORT_EVERY_HOURS`), plus an immediate alert the first time the balance
hits the limit or the meter can't be read. Reports are silent Telegram
notifications unless the balance is low, so they don't buzz you all day.

## Settings (`wrangler.toml` → `[vars]`)

| Var | Default | Meaning |
|---|---|---|
| `ACCOUNT_NUMBER` | (not in the repo) | Optional fallback. Store the account number in KV instead: `curl -X PUT "https://<worker>/account?token=<TRIGGER_TOKEN>" --data '{"accountNumber":"..."}'` |
| `TIMEZONE` | `Europe/Istanbul` | Time zone used in reports |
| `LOW_BALANCE_TL` | `200` | Alert threshold; empty uses Kıb-Tek's own warning limit |
| `REPORT_COOLDOWN_SECONDS` | `300` | Minimum gap between manual `/report` calls |

To change how often it runs, edit `crons` in `wrangler.toml` (e.g. `"0 */3 * * *"` for every 3 hours).

## Postpaid (billed) accounts

Set `ACCOUNT_TYPE = "postpaid"` in `wrangler.toml` and store the postpaid account number with `PUT /account`. One Worker follows one account.

Kıb-Tek's public page shows much less for postpaid than for prepaid: whether the meter is active and,
at most, an amount to pay. The bills themselves (dates, kWh) need a login with a phone number, ID number
and verification code, so the Worker can't read them. Instead:

- the amount going up is a **new bill**, and going down is a **payment** (taken off the oldest bill first);
- due dates are estimates, 30 days after the amount went up (Kıb-Tek's payment period);
- a message is sent only when something happens: new bill, payment, 5 days before the due date, overdue,
  or the meter stops or starts being active. There are no routine 6-hourly reports.

**Not yet tested with a real postpaid account.** The page format comes from the code of Kıb-Tek's own payment page.
If the amount doesn't show, open `/status?token=...`: `fields` lists what Kıb-Tek sent (names only).

Prepaid and postpaid data are stored separately, so changing the type doesn't mix or delete history.

## Local development

```bash
cp .dev.vars.example .dev.vars   # fill in your values
npm run dev                      # then open http://localhost:8787/__scheduled to fire the cron
npm test
```

## Dashboard

A password-protected web dashboard lives in [`dashboard/`](dashboard/README.md) and deploys to Vercel.

## Notes

- Kıb-Tek has no official API. If they redesign the site the Worker will send you an
  "❌ could not read account" message instead of a report; the parser is in `src/kibtek.js`.
- Usage is worked out from balance drops between hourly readings (stored in KV, about a month).
  Everything fits comfortably in Cloudflare's free plan.
