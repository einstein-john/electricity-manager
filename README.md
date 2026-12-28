# VoltWise electricity monitor (Kıb-Tek)

A Cloudflare Worker (`src/`) and a Next.js app (`dashboard/`) that follow Kıb-Tek electricity
meters, prepaid and postpaid, for several people. Each person signs in with an emailed link, adds
their own electricity number, and sees their own balance, usage and top-ups, or their bills and
payments. They get an email when the balance reaches their warning level or a bill needs attention,
and a notification on each phone or computer where they turn that on.

It reads the same public page as https://online.kibtek.com → "Ön Ödemeli İşlemler"
(enter account number → balance).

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

## How it works

- **Sign-in:** a link and a 6-digit code, sent with [Resend](https://resend.com). Both work once, for
  15 minutes. The code is for people who open VoltWise from their home screen. Only hashes of links,
  codes and sessions are stored.
- **Who can join:** anyone (`SIGNUP = "open"`). With `"invite"`, only the addresses the owner adds
  under Alerts → People get in.
- **Data:** a D1 database (`migrations/`). Each meter belongs to one person, and every query is tied to
  the signed-in person.
- **Readings:** the cron runs every 5 minutes and reads up to 4 due meters, so about 48 meters an hour
  fit in Cloudflare's free plan. Beyond that, each meter is simply read less often.
- **Electricity numbers:** Kıb-Tek shows a balance to anyone who has the number, so the app can't prove
  a meter is yours. It asks people to confirm it, never shows the name or address Kıb-Tek holds, and
  lets each person try only 5 numbers a day.
- **The owner** (`OWNER_EMAIL`) keeps the Telegram bot, the report every 6 hours and the error messages.
  Everyone else gets low-balance emails and any report they ask for, which keeps email use low
  (Resend's free plan allows 100 a day, sign-in emails included). At most 40 a day go to addresses
  without an account, so a flood of sign-ups can't lock existing people out.
- **Notifications** (`src/push.js`) use web push, which works on Android, iPhone and computers without
  an app store. People turn them on per device under Alerts. On iPhone and iPad that needs iOS 16.4 and
  VoltWise on the Home Screen; the app shows the steps. They come on top of the email or Telegram
  alert, never for routine reports, and an alert counts as sent if any one of them gets through. They
  show no amounts unless the person allows it on that device, and never the electricity number. Signing
  out turns them off on that device. Each person can have 5 devices; a sixth replaces the one that
  hasn't opened the app for longest. The Worker makes its own signing keys on first use and keeps them
  in the `meta` table: deleting them turns notifications off for everyone.
- **Topping up** happens on Kıb-Tek's site: the button opens their payment page with the number entered.
- **Prepaid or postpaid:** the app looks for a new number in both of Kıb-Tek's sections, so nobody has
  to say how they pay. The answer is stored as the meter's `type`.

### Postpaid (billed) accounts

Kıb-Tek's public page shows only whether the meter is on and, at most, one amount to pay. The bills
themselves need a phone number, an ID number and a code, so the app works them out: a rise in the
amount is a new bill, a fall is a payment (oldest bill first), and a bill is taken to be due 30 days
after it appeared. People are told once about each new bill, payment, reminder (5 days before), overdue
bill and power cut. A missing amount is shown as unknown, never as zero.

**Kıb-Tek may show no amount at all.** The one real postpaid account checked so far (December 2026)
came back with the meter's state but no amount. For such an account only power cuts can be followed;
bills start working if an amount appears. `GET /status` on a postpaid owner meter lists the `fields`
Kıb-Tek sent.

- **Bug reports and feature requests** sent from the Alerts tab become issues in `GITHUB_REPO`. The
  issue never says who sent it, and email addresses and long numbers are taken out of the text. The
  database keeps the sender next to the issue number. Limits: 5 a day per person, 30 a day in all.
  The owner gets a Telegram message for each one.

## Hosting

There is one hosted VoltWise for everyone; people sign up in the app and nobody deploys their own.
Pushing to `main` deploys both parts (Cloudflare for the Worker, Vercel for `dashboard/`). Everything
that belongs to a person (electricity number, warning level, where alerts go) is stored with their
account. The Worker itself only needs these secrets, set in the Cloudflare dashboard:

| Secret | What it is |
|---|---|
| `TRIGGER_TOKEN` | a long random string, shared with the dashboard |
| `RESEND_API_KEY` | a Resend key with sending access |
| `EMAIL_FROM` | for example `VoltWise <login@your-domain.com>`, on a domain verified in Resend |
| `OWNER_EMAIL` | the address the owner signs in with |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | the owner's Telegram reports |
| `GITHUB_REPO` | where reports go, as `owner/name` |
| `GITHUB_TOKEN` | a fine-grained GitHub token for that repository only, with **Issues: Read and write**. It expires; without a working one, reports can't be sent |

Without the two GitHub settings the app simply doesn't show the report form.

After adding a file to `migrations/`, run `npx wrangler d1 migrations apply voltwise --remote` before
merging: pushing to `main` doesn't change the database.

**Coming from the single-meter version:** the first run copies the account number, history, status and
corrections from KV to the owner's login. KV is left as it was.

## Maintenance

These work on the owner's meter and need `Authorization: Bearer <TRIGGER_TOKEN>` (or `?token=`):
`GET /status`, `GET /report`, `GET /history?hours=168`, `GET|PUT /corrections`, `GET /account`,
`POST /history/record`, `POST /history/remove?from=ISO&to=ISO`.

Never commit real account numbers, balances or email addresses. Settings are explained in `wrangler.toml`.

## Tests

`npm test` runs the Worker in Cloudflare's local runtime with a local database. Kıb-Tek, Resend, GitHub and
Telegram are replaced with stand-ins, so nothing real is contacted.
