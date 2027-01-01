# VoltWise dashboard (Vercel)

Next.js dashboard for the electricity Worker, built from the VoltWise designs in UX Pilot:
**Now** (balance, how long it lasts, yesterday, last 7 days), **History** (daily average, a bar per
day for the week or month, and the money details behind a tap) and **Settings** (notifications, reports, sharing an apartment and the account, with the owner's guest list).

It never contacts Kıb-Tek itself. The browser talks to this app's `/api/*` routes, and those call the
Worker's `/app/*` API with the service token, which stays on the server. Answers are private to the
signed-in person and are never cached.

## Signing in

People enter their email and get a link and a 6-digit code (see the main README). The link opens
`/signin`, which waits for a tap so that mail scanners opening links can't use it up. The session
is a random token in an HttpOnly cookie and lasts 90 days.

An invitation to an apartment opens `/join#CODE`. The code is kept in that browser until it's answered,
so it's still there after signing in through the emailed link. Someone who signs in elsewhere, such as
the app on their Home Screen, types the code instead.

## Hosting

Vercel deploys this folder from `main`. Its environment variables (see `.env.example`): `WORKER_URL`,
`TRIGGER_TOKEN` (same as the Worker's), `TIMEZONE`, and `APP_URL` (this app's address, used in the
sign-in links).

Kıb-Tek only exposes the balance in TL, so usage is shown as TL spent (balance drops
between hourly readings); a rise in balance is recorded as a top-up.

## Usage statistics (PostHog)

Off until `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` and `NEXT_PUBLIC_POSTHOG_HOST` are set and the app is
redeployed. It counts screens opened and actions that worked (signing in, saving a number, sending a
report and so on), per browser and not per person. `lib/analytics.js` lists everything that may be
sent; balances, electricity numbers, emails and what people type are never included. Click capture and
screen recording are off, because the screens show those details.

### Feature flags

`useFlag` in `app/analytics.js` reads a PostHog feature flag. It sends only the browser's anonymous
number and `owner` (true or false), so in PostHog a flag can be released to the owner first (person
property `owner` = true), then to a share of browsers. Without PostHog, flags are off.

No screen uses a flag at the moment.

Before deleting a flag in PostHog, take it out of the code: a missing flag counts as off.

The browser sends straight to PostHog. Don't put PostHog behind a rewrite on this app's own
address: rewrites pass cookies on, and the session cookie would go with them.

## Local

```bash
cp .env.example .env.local   # fill in
npm install && npm run dev
npm test
```
