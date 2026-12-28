import { NextResponse } from "next/server";
import { enterGuestPortal } from "@/server/guest-session";
import { HttpProblem } from "@/server/errors";
import { publicRoute } from "@/server/public";

/**
 * Every link we write to a guest lands here: cookie set, then their page (spec 10 §10.6). A message
 * about money leads straight to the payment; `to` names a page of ours, never an address.
 */
export const GET = publicRoute("guest_portal", async (req) => {
  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token") ?? "";
  try {
    await enterGuestPortal(token);
  } catch (e) {
    if (e instanceof HttpProblem)
      return NextResponse.redirect(new URL("/guest?error=invalid", req.url));
    throw e;
  }
  const page = searchParams.get("to") === "pay" ? "/guest/pay" : "/guest";
  return NextResponse.redirect(new URL(page, req.url));
});
