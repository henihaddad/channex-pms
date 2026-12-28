import { NextResponse } from "next/server";
import { magicLinkFlow } from "@/server/auth-flows";
import { HttpProblem } from "@/server/errors";
import { publicRoute } from "@/server/public";

/**
 * Sign-in link landing (spec 02 §2.6): consume the token, start the session, go where the link was for.
 * One that has run out leads to the page that sends a new one: the console's, or the owner portal's.
 */
export const GET = publicRoute("auth", async (req) => {
  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token") ?? "";
  const again = searchParams.get("from") === "login" ? "/login?link=1&" : "/owner-login?";
  let next: string;
  try {
    next = (await magicLinkFlow(token)).next;
  } catch (e) {
    if (e instanceof HttpProblem)
      return NextResponse.redirect(new URL(`${again}error=invalid`, req.url));
    throw e;
  }
  return NextResponse.redirect(new URL(next, req.url));
});
