# VoltWise dashboard (Vercel)

Next.js dashboard for the electricity Worker, built from the VoltWise designs in UX Pilot:
**Now** (balance, last hour, today, time left, last 24 h chart), **History** (daily average, a bar per
day for the week or month, and the money details behind a tap) and **Alerts** (send a Telegram report now, limit, last alert).

It never scrapes Kıb-Tek itself. It reads the Worker's stored hourly readings (`/history`),
cached for 5 minutes, so it adds almost nothing to Worker usage. The Worker token stays on
the server; the browser only talks to this app's `/api/*` routes.

## PIN lock

The app opens on a PIN keypad (no browser password prompt). The PIN is checked on the server,
and a signed, HttpOnly session cookie keeps you unlocked for 30 days ("Lock dashboard" on the
Alerts tab signs you out; changing the PIN signs everyone out).

Every wrong PIN is counted per IP in the Worker's KV. **After 10 wrong tries that IP is blocked**
(even the right PIN is refused) until you remove it:

- `https://your-worker.example.com/auth/blocked?token=<TRIGGER_TOKEN>`: list blocked IPs
- `https://your-worker.example.com/auth/unblock?ip=<IP>&token=<TRIGGER_TOKEN>`: unblock one
- or Cloudflare dashboard → Storage → KV → `electricity-monitor-READINGS` → delete the `blocked:<IP>` key

## Deploy on Vercel

1. New Project → import `<you>/electricity-manager` → **Root Directory: `dashboard`**.
2. Environment variables (see `.env.example`):
   - `WORKER_URL` = `https://your-worker.example.com`
   - `TRIGGER_TOKEN` = same value as the Worker's `TRIGGER_TOKEN` secret
   - `DASHBOARD_PIN` = the PIN for the keypad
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
