import { forbidden, notFound, redirect } from "next/navigation";
import { HttpProblem } from "./errors";

/**
 * What a page loads is asked for by its address, so what is refused for its form is an address
 * with half an id in it: cut off in a mail, or typed by hand. Nothing stands there. It is noticed
 * by the schema of what the page loads, or by Postgres where there is none.
 */
function noSuchAddress(e: unknown): boolean {
  if (e instanceof HttpProblem) return e.status === 400 && e.code === "bad_request";
  if (e instanceof Error && e.name === "ZodError") return true;
  for (let at = e, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++)
    if (/invalid input syntax for type (?:uuid|date)|date\/time field value/.test(at.message))
      return true;
  return false;
}

/**
 * Server components cannot set status codes, so a permission failure inside a
 * page becomes a Next interrupt: 401 redirects to sign-in, 403 renders
 * `forbidden.tsx` with a 403 status, 404 renders not-found. Anything else is a bug.
 * A console that is closed for the bill (§12.3) leads to where it is opened again.
 */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpProblem) {
      if (e.status === 401) redirect("/login");
      if (e.status === 403 && e.code === "step_up_required") redirect("/step-up");
      if (e.status === 403 && e.code === "tenant_suspended") redirect("/settings/billing");
      if (e.status === 403) forbidden();
      if (e.status === 404) notFound();
    }
    if (noSuchAddress(e)) notFound();
    throw e;
  }
}

/** One part of a page: left out when the person may not see it, so that the page still works. */
export async function partOf<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpProblem && (e.status === 403 || e.status === 404)) return null;
    throw e;
  }
}
