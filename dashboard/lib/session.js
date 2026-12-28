// The session cookie holds a random token; the Worker knows whose it is.
export const COOKIE = "vw_sid";
export const cookieOptions = (maxAge) => ({ httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge });
