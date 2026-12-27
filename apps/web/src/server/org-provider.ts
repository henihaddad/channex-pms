import type { ConnectivityProvider, PaymentProvider } from "@pms/core";
import { connectivityFor, paymentsFor } from "@pms/jobs";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * The channel provider this organization talks to. Every console call to a channel goes through
 * here, never through `container().provider`: a sample portfolio (spec 12 §12.3b) gets one that
 * refuses, so nothing made up ever reaches Channex.
 */
export async function orgProvider(
  ctx: Pick<ActorCtx, "tx" | "orgId">,
): Promise<ConnectivityProvider> {
  const c = await container();
  return connectivityFor(ctx.tx, ctx.orgId, c.provider);
}

/** The card processor of a booking site: a sample portfolio's accepts every card and charges none. */
export async function orgPayments(orgId: string): Promise<PaymentProvider> {
  const c = await container();
  return paymentsFor(c.db.db, orgId, c.payments);
}
