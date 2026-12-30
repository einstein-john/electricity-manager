// Shows notifications from VoltWise, and a page of our own when Vercel has paused the app. It caches
// nothing, so the app always loads the live version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  await self.registration.navigationPreload?.enable(); // so opening the app doesn't wait for this file to start
  await self.clients.claim();
})()));

// Vercel then answers everything with its own error page, so only something already on the device can
// say more. Everything else, being offline included, goes through untouched.
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate" || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const res = (await e.preloadResponse) || (await fetch(e.request));
    const paused = /^DEPLOYMENT_(DISABLED|PAUSED)$/.test(res.headers.get("x-vercel-error")) || res.status === 402; // as in lib/limits.js
    return paused ? new Response(PAUSED, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }) : res;
  })());
});

// The same words as app/Limit.js; a test keeps them equal. Nothing here may load another file.
const TEXT = {
  en: {
    title: "VoltWise is paused",
    why: "It has probably used up its hosting allowance, so the app can't open. We don't know yet when it will be back.",
    safe: "Your readings are safe. Your meter should still be checked, and your alerts should still arrive.",
    retry: "Try again",
    kibtek: "Open Kıb-Tek's site",
  },
  tr: {
    title: "VoltWise duraklatıldı",
    why: "Büyük olasılıkla barındırma kotası doldu, bu yüzden uygulama açılamıyor. Ne zaman geri geleceği henüz belli değil.",
    safe: "Kayıtlarınız güvende. Sayacınız okunmaya, uyarılarınız da gelmeye devam etmeli.",
    retry: "Yeniden dene",
    kibtek: "Kıb-Tek'in sitesini aç",
  },
};
const PAUSED = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>VoltWise</title>
<style>
:root { color-scheme: light; --bg: #fff; --fg: #141414; --soft: #6b6b6b; }
[data-theme=dark] { color-scheme: dark; --bg: #0f0f10; --fg: #f2f2f2; --soft: #a6a6ab; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font-family: Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 440px; margin: 0 auto; padding: 9vh 24px 40px; }
.logo { width: 64px; height: 64px; border-radius: 18px; background: #ff5a1f; color: #fff; display: grid; place-items: center; }
h1 { font-size: 30px; letter-spacing: -.01em; margin: 28px 0 0; }
p { font-size: 18px; line-height: 1.45; color: var(--soft); margin: 12px 0 0; }
button { width: 100%; height: 56px; margin-top: 32px; border: 0; border-radius: 14px; background: var(--fg); color: var(--bg); font: 600 19px Inter, system-ui, sans-serif; cursor: pointer; }
a { display: inline-flex; align-items: center; min-height: 44px; margin-top: 20px; font-size: 17px; color: var(--soft); text-underline-offset: 4px; }
button:focus-visible, a:focus-visible { outline: 2px solid #ff5a1f; outline-offset: 2px; }
</style></head><body><main>
<div class="logo"><svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></div>
<h1 id="title"></h1><p id="why"></p><p id="safe"></p><button id="retry"></button><a id="kibtek" target="_blank" rel="noopener"></a>
</main><script>
var saved = {};
try { saved = { theme: localStorage.theme, lang: localStorage.lang }; } catch (e) {}
var text = ${JSON.stringify(TEXT)}, lang = text[saved.lang] ? saved.lang : /^tr/i.test(navigator.language) ? "tr" : "en";
document.documentElement.lang = lang;
if (saved.theme === "dark") document.documentElement.dataset.theme = "dark";
for (var id in text[lang]) document.getElementById(id).textContent = text[lang][id];
document.getElementById("kibtek").href = "https://online.kibtek.com/?lang=" + lang;
document.getElementById("retry").onclick = function () { location.reload(); };
</script></body></html>`;

// Something must be shown for every message, or Safari takes the permission away.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "VoltWise", {
    body: m.body || "Tap to open VoltWise.", tag: m.tag || "voltwise", renotify: true,
    data: { meter: m.meter }, icon: "/icon-192.png", badge: "/badge-96.png",
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const id = e.notification.data?.meter; // set when the person follows several meters
  const url = id ? `/?meter=${encodeURIComponent(id)}` : "/";
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    try { await open.navigate(url); } catch { /* already in front; it just doesn't reload */ }
  })());
});
