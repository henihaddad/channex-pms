import { NextResponse } from "next/server";
import { enterGuestPortal } from "@/server/guest-session";
import { HttpProblem } from "@/server/errors";
import { publicRoute } from "@/server/public";

/** Where a link may lead: the stay, or straight to its online check-in. */
const PLACES: Readonly<Record<string, string>> = { "check-in": "/guest/check-in" };

/** The confirmation mail's portal link lands here: cookie set, then the portal (spec 10 §10.6). */
export const GET = publicRoute("guest_portal", async (req) => {
  const query = new URL(req.url).searchParams;
  const token = query.get("token") ?? "";
  try {
    await enterGuestPortal(token);
  } catch (e) {
    if (e instanceof HttpProblem)
      return NextResponse.redirect(new URL("/guest?error=invalid", req.url));
    throw e;
  }
  const to = PLACES[query.get("to") ?? ""] ?? "/guest";
  return NextResponse.redirect(new URL(to, req.url));
});
