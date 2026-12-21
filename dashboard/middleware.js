import { NextResponse } from "next/server";
import { COOKIE, verifySession } from "./lib/session.js";

// The page itself loads freely and shows the PIN keypad; the data APIs need a valid session.
export async function middleware(req) {
  if (await verifySession(req.cookies.get(COOKIE)?.value)) return NextResponse.next();
  return NextResponse.json({ error: "locked" }, { status: 401, headers: { "cache-control": "no-store" } });
}

export const config = { matcher: ["/api/data", "/api/send", "/api/logout"] };
