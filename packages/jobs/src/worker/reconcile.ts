import type { Clock, ConnectivityProvider } from "@pms/core";
import { AriStorePerCall, asSystem, rawRows, sql, type Db } from "@pms/db";
import { verify, type CircuitBreaker, type RateLimiter } from "@pms/sync";
import type { Logger } from "@pms/runtime";
import { LocalDate } from "@pms/core";
import { queueAriPush } from "../ari-events.js";

export const RECONCILE_HORIZON_DAYS = 365;

/** Nightly drift check per property (spec 05 §5.4.6 #1): read back, compare, and send what differs again. */
export async function reconcileProperty(
  deps: {
    db: Db;
    provider: ConnectivityProvider;
    limiter: RateLimiter;
    breaker: CircuitBreaker;
    clock: Clock;
    log: Logger;
  },
  orgId: string,
  propertyId: string,
  timezone: string,
  jobId: string,
): Promise<number> {
  const today = deps.clock.today(timezone);
  const drift = await verify(
    {
      orgId,
      propertyId,
      provider: deps.provider,
      store: new AriStorePerCall(deps.db, orgId),
      limiter: deps.limiter,
      breaker: deps.breaker,
      clock: deps.clock,
      meta: { dedupeKey: `reconcile:${jobId}`, requestId: `job:${jobId}` },
      log: deps.log,
    },
    today.toString(),
    today.plusDays(RECONCILE_HORIZON_DAYS).toString(),
  );
  // Sync health shows when the channel's copy was last checked and what it found
  await asSystem(deps.db, orgId, async (tx) => {
    await rawRows(
      tx,
      sql`update property set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('lastVerifiedAt', ${deps.clock.now().toString()}::text, 'lastDrift', ${drift}::int) where id = ${propertyId}`,
    );
    if (drift > 0)
      await queueAriPush(tx, orgId, propertyId, deps.clock.now().epochMilliseconds, "reconcile");
  });
  deps.log.info({ orgId, propertyId, drift }, "ari.reconcile.done");
  return drift;
}

export { LocalDate };
