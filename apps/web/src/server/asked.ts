import { headers } from "next/headers";
import { ASKED_HEADER } from "@/lib/asked";

/**
 * The page this request asks for, query included: where to come back to after signing in or typing
 * the password again. The proxy writes it down, because a server component cannot see its own
 * address; without the proxy the page the browser came from is the best guess.
 */
export async function askedPath(): Promise<string> {
  const h = await headers();
  const asked = h.get(ASKED_HEADER);
  if (asked) return asked;
  const from = h.get("referer");
  if (!from || !URL.canParse(from)) return "/";
  const u = new URL(from);
  return u.pathname + u.search;
}

/** `/login?next=…`, or plain when there is nothing to come back to. */
export const via = (door: "/login" | "/step-up", next: string): string =>
  next === "/" ? door : `${door}?next=${encodeURIComponent(next)}`;
