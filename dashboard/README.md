# VoltWise dashboard (Vercel)

Next.js dashboard for the electricity Worker, built from the VoltWise designs in UX Pilot:
**Now** (balance, last hour, today, time left, last 24 h chart), **History** (day / week / month,
breakdown, top-ups) and **Alerts** (send a Telegram report now, limit, last alert).

It never scrapes Kıb-Tek itself. It reads the Worker's stored hourly readings (`/history`),
cached for 5 minutes, so it adds almost nothing to Worker usage. The Worker token stays on
the server; the browser only talks to this app's `/api/*` routes, behind a password.

## Deploy on Vercel

1. New Project → import `einstein-john/electricity-manager` → **Root Directory: `dashboard`**.
2. Environment variables (see `.env.example`):
   - `WORKER_URL` = `https://power.damtowise.xyz`
   - `TRIGGER_TOKEN` = same value as the Worker's `TRIGGER_TOKEN` secret
   - `DASHBOARD_PASSWORD` = password for the browser login prompt (any username)
   - `TIMEZONE` = `Europe/Istanbul`
3. Deploy.

Kıb-Tek only exposes the balance in TL, so usage is shown as TL spent (balance drops
between hourly readings); a rise in balance is recorded as a top-up.

## Local

```bash
cp .env.example .env.local   # fill in
npm install && npm run dev
npm test
```
