import { NextResponse, type NextRequest } from "next/server";
import { ASKED_HEADER, askedOf } from "@/lib/asked";
import { keyIn, LINK_HEADER } from "@/lib/link";

/** A path and everything below it: `/book` covers `/book/…`, never `/booking-engine`. */
const PUBLIC_PATHS = [
  "/login",
  "/owner-login",
  "/book",
  "/guest",
  // what a guest is asked to pay, opened from a message or an email
  "/pay",
  "/widget.js",
  // the service workers of the cleaners' page and of the notifications: a browser refuses one that
  // answers with a redirect
  "/sw.js",
  "/push-sw.js",
  "/signup",
  "/totp",
  "/invite",
  "/api",
  "/webhooks",
  "/_next",
  // OAuth discovery and the endpoints MCP clients call without a session (spec 04 §4.7b);
  // /oauth/authorize is a console page and goes through the session logic below
  "/.well-known",
  "/oauth/metadata",
  "/oauth/register",
  "/oauth/token",
  "/oauth/revoke",
];

/** `favicon.ico`, `icon-192.png`, `app.webmanifest`: fetched by the browser itself, without a session. */
const OF_THE_BROWSER = /^\/(?:(?:favicon|icon)[-.\w]*|[-.\w]+\.webmanifest)$/;

/** Whether a page is for people without a session: guests, bookers, somebody signing in. */
export const isPublicPath = (pathname: string): boolean =>
  OF_THE_BROWSER.test(pathname) ||
  PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/**
 * Routing only; the server verifies every token. With no session at all a console page goes
 * to the login page. With the short-lived access token lapsed but the 30-day refresh token
 * still there, a page load goes through the refresh route and comes straight back, so a
 * signed-in person is not asked for their password every fifteen minutes (spec 02 §2.6).
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // whoever works with a link of their own: the key in the address is all it takes (spec 02 RBAC-13)
  const key = keyIn(pathname);
  if (key !== null) return onTo(request, { [LINK_HEADER]: key });
  if (isPublicPath(pathname)) return NextResponse.next();
  const asked = askedOf(pathname, search);
  const access = request.cookies.get("pms_at");
  const refresh = request.cookies.get("pms_rt");
  if (!access && !refresh) {
    // a page load comes back here after signing in (the login page follows same-site paths only)
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search =
      request.method === "GET" && asked !== "/" ? `?next=${encodeURIComponent(asked)}` : "";
    return NextResponse.redirect(url);
  }
  // prefetches and form posts are left alone: the first would rotate the token behind the
  // user's back, the second cannot survive a redirect; the shell renews those sessions itself
  const prefetch =
    request.headers.get("next-router-prefetch") === "1" ||
    request.headers.has("next-router-segment-prefetch") ||
    request.headers.get("purpose") === "prefetch" ||
    request.headers.get("sec-purpose")?.includes("prefetch") === true;
  if (!access && refresh && request.method === "GET" && !prefetch) {
    const url = request.nextUrl.clone();
    url.pathname = "/api/v1/auth/refresh";
    url.search = `?next=${encodeURIComponent(asked)}`;
    return NextResponse.redirect(url);
  }
  // a page cannot see its own address, and has to name it when it sends somebody to sign in
  return onTo(request, { [ASKED_HEADER]: asked });
}

/** On to the page, with what only this function may tell it. */
function onTo(request: NextRequest, told: Record<string, string>): NextResponse {
  const headers = new Headers(request.headers);
  for (const name of [ASKED_HEADER, LINK_HEADER]) headers.delete(name);
  for (const [name, value] of Object.entries(told)) headers.set(name, value);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
