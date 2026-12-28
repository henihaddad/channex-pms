import type { Clock, ConnectivityProvider } from "@pms/core";
import { AriStorePerCall, asSystem, rawRows, sql, type Db } from "@pms/db";
import { verify, type CircuitBreaker, type RateLimiter } from "@pms/sync";
import type { Logger } from "@pms/runtime";
import { LocalDate } from "@pms/core";
import { queueLeftBehind } from "../ari-events.js";

export const RECONCILE_HORIZON_DAYS = 365;

/**
 * How long a check that was asked for still has to wait. Every push of ours comes back as a
 * webhook that asks for one: they share the check of their minute, so it runs once that minute is
 * over and sees everything reported in it.
 */
export function untilMinuteEnds(askedAt: string, nowMs: number): number {
  return Math.max(0, (Math.floor(Date.parse(askedAt) / 60_000) + 1) * 60_000 - nowMs);
}

/** Drift check of a property (spec 05 §5.4.6): read back, compare, and send again what the channel shows differently. */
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
  const now = deps.clock.now();
  // Sync health shows when the channel's copy was last checked and what it found
  await asSystem(deps.db, orgId, async (tx) => {
    await rawRows(
      tx,
      sql`update property set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('lastVerifiedAt', ${now.toString()}::text, 'lastDrift', ${drift}::int) where id = ${propertyId}`,
    );
    if (drift > 0) await queueLeftBehind(tx, orgId, propertyId, now.epochMilliseconds, "check");
  });
  deps.log.info({ orgId, propertyId, drift }, "ari.reconcile.done");
  return drift;
}

export { LocalDate };
