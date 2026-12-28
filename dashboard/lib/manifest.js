// The installed app's settings. Android paints the strip behind its home bar with these colours, not
// the page's own, so there's one manifest per theme and layout.js links the one in use. An app that
// is already installed takes over new colours when Chrome next checks for changes.
export const COLORS = { light: "#ffffff", dark: "#0f0f10" }; // the same as --bg in globals.css

export const manifest = (theme) => new Response(JSON.stringify({
  id: "/", // the same for both, so they stay one app
  name: "VoltWise",
  short_name: "VoltWise",
  description: "Electricity balance, usage and alerts",
  start_url: "/",
  display: "standalone",
  background_color: COLORS[theme],
  theme_color: COLORS[theme],
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
}), { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=0, must-revalidate" } });
