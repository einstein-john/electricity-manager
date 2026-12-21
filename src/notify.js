// Sends the report to every channel that has its secrets set.
export async function notify(env, report) {
  const sent = [];
  const errors = [];

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: report.text, disable_notification: !report.low }),
      });
      if (!r.ok) throw new Error(`Telegram HTTP ${r.status}: ${await r.text()}`);
      sent.push("telegram");
    } catch (e) { errors.push(String(e)); }
  }

  if (env.RESEND_API_KEY && env.REPORT_EMAIL_TO && env.REPORT_EMAIL_FROM) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.RESEND_API_KEY}` },
        body: JSON.stringify({ from: env.REPORT_EMAIL_FROM, to: env.REPORT_EMAIL_TO.split(","), subject: report.subject, text: report.text }),
      });
      if (!r.ok) throw new Error(`Resend HTTP ${r.status}: ${await r.text()}`);
      sent.push("email");
    } catch (e) { errors.push(String(e)); }
  }

  if (!sent.length && !errors.length) errors.push("No report channel configured: set the Telegram or Resend secrets.");
  return { sent, errors };
}
