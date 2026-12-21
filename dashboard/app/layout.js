import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], display: "swap" });

export const metadata = { title: "VoltWise", description: "Electricity balance and usage" };
export const viewport = { themeColor: "#ffffff", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `try{if(localStorage.theme==='dark')document.documentElement.dataset.theme='dark'}catch(e){}` }} />
      </head>
      <body className={inter.className}>{children}</body>
    </html>
  );
}
