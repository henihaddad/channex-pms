import type { NextRequest } from "next/server";
import { problemResponse, type RouteHandler, type RouteParams } from "./with-permission";
import { kickOutbox } from "./outbox-kick";

export type PublicReason =
  | "health"
  | "auth"
  /** Somebody's own account: who is signed in decides, no role of an organization (spec 02 §2.6a). */
  | "own_account"
  | "webhook"
  | "booking_engine"
  | "guest_portal"
  /** The page behind a payment link: the token in the address names one link of one booking. */
  | "payment_link"
  /** The page behind a quote: the token in the address names one offer to one guest. */
  | "stay_quote"
  /** A cleaner's page: the token in the address names one person who cleans for one host. */
  | "cleaner_link"
  /** What a phone reads to put us on its Home Screen: a name, icons and the first page. */
  | "app_manifest"
  | "catalogue"
  | "calendar_export"
  | "test_hook"
  /** The MCP transport: the route checks the API key itself, every tool runs through withPermission. */
  | "mcp"
  /**
   * "Sign in with OTAbridge" for MCP clients (spec 04 §4.7b): discovery metadata, client
   * registration, token and revocation endpoints. They authenticate the client and the code or
   * token themselves; consent is a withPermission action on the authorize page.
   */
  | "oauth";

const PUBLIC = Symbol.for("pms.public");

/**
 * Deliberately unauthenticated handlers. The reason is a literal so the build
 * check can list every public surface (spec 02 RBAC-1: nothing is unwrapped by accident).
 */
export function publicRoute(
  reason: PublicReason,
  handler: (req: NextRequest, params: RouteParams) => Promise<Response>,
): RouteHandler {
  const fn: RouteHandler = async (req, { params }) => {
    try {
      const res = await handler(req, await params);
      await kickOutbox();
      return res;
    } catch (e) {
      return problemResponse(e);
    }
  };
  return Object.assign(fn, { [PUBLIC]: reason });
}

export function publicAction<A extends unknown[], O>(
  reason: PublicReason,
  handler: (...args: A) => Promise<O>,
): (...args: A) => Promise<O> {
  const wrapped = async (...args: A): Promise<O> => {
    try {
      return await handler(...args);
    } finally {
      // a redirect is thrown, and the booking made before it has to reach the channels all the same
      await kickOutbox();
    }
  };
  return Object.assign(wrapped, { [PUBLIC]: reason });
}
