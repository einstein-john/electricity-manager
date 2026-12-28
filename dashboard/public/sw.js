// Shows notifications from VoltWise. It caches nothing, so the app always loads the live version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Something must be shown for every message, or Safari takes the permission away.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "VoltWise", {
    body: m.body || "Tap to open VoltWise.", tag: m.tag || "voltwise", renotify: true,
    icon: "/icon-192.png", badge: "/badge-96.png",
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return self.clients.openWindow("/");
    await open.focus();
    try { await open.navigate("/"); } catch { /* already in front; it just doesn't reload */ }
  })());
});
