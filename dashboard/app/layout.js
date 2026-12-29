import { Inter } from "next/font/google";
import { COLORS } from "../lib/manifest.js";
import { requestLang } from "../lib/request-lang.js";
import Lang from "./Lang.js";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], display: "swap" });

export const metadata = {
  title: "VoltWise",
  description: "Electricity balance, usage and alerts",
  applicationName: "VoltWise",
  appleWebApp: { capable: true, title: "VoltWise", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  robots: { index: false, follow: false },
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// Runs before the page is drawn, and again when the theme is switched. The colours of the phone's own
// bars follow the theme chosen in the app, not the phone's setting, so they always match the page.
const themeScript = `
window.setTheme = function (dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "";
  var put = function (tag, key, name, attr, value) {
    var el = document.querySelector(tag + "[" + key + "='" + name + "']");
    if (!el) { el = document.createElement(tag); el.setAttribute(key, name); document.head.appendChild(el); }
    el.setAttribute(attr, value);
  };
  put("meta", "name", "theme-color", "content", dark ? "${COLORS.dark}" : "${COLORS.light}");
  put("link", "rel", "manifest", "href", dark ? "/manifest-dark.webmanifest" : "/manifest.webmanifest");
};
var saved = null;
try { saved = localStorage.theme; } catch (e) {}
setTheme(saved === "dark");`;

export default async function RootLayout({ children }) {
  const lang = await requestLang();
  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className={inter.className}><Lang value={lang}>{children}</Lang></body>
    </html>
  );
}
