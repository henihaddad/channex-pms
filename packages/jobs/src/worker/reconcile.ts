import type { Clock, ConnectivityProvider } from "@pms/core";
import { AriStorePerCall, asSystem, rawRows, sql, type Db } from "@pms/db";
import { verify, type CircuitBreaker, type RateLimiter } from "@pms/sync";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "../ari-events.js";
import { currenciesOf, knownPlansOnly, ratePlans } from "./ari-push.js";

export const RECONCILE_HORIZON_DAYS = 365;

/**
 * Compare a property's calendar with the channel's copy (spec 05 §5.4.6): read back, compare, and
 * send again what differs. Every night, on request, and when a webhook reports a change that was not
 * ours. Local state is the truth, so what somebody changed on the other side is put back.
 */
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
  jobId: string,
): Promise<number> {
  const plans = await ratePlans(deps.db, orgId, propertyId);
  const today = deps.clock.today(plans.timezone ?? "UTC");
  // a change reported while we read may have been missed: only what was reported before is settled
  const began = deps.clock.now().toString();
  const drift = await verify(
    {
      orgId,
      propertyId,
      provider: deps.provider,
      store: knownPlansOnly(propertyId, new AriStorePerCall(deps.db, orgId), plans, deps.log),
      limiter: deps.limiter,
      breaker: deps.breaker,
      clock: deps.clock,
      meta: { dedupeKey: `reconcile:${jobId}`, requestId: `job:${jobId}` },
      currencies: currenciesOf(plans),
      log: deps.log,
    },
    today.toString(),
    today.plusDays(RECONCILE_HORIZON_DAYS).toString(),
  );
  await asSystem(deps.db, orgId, async (tx) => {
    // Sync health shows when the channel's copy was last checked and what it found
    await rawRows(
      tx,
      sql`update property set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('lastVerifiedAt', ${began}::text, 'lastDrift', ${drift}::int) where id = ${propertyId}`,
    );
    if (drift > 0)
      await queueAriPush(tx, orgId, propertyId, deps.clock.now().epochMilliseconds, "reconcile");
  });
  deps.log.info({ orgId, propertyId, drift }, "ari.reconcile.done");
  return drift;
}

/** Between two comparisons that reports of changes ask for. */
const REPORTS_APART_MS = 10 * 60_000;

/**
 * When a change that a webhook reported is looked at: at once, and not again within ten minutes of
 * the last comparison. Without the pause a channel that keeps a value of its own (a price limit set
 * in Channex) and we would correct each other for ever. Null when a comparison that began later has
 * seen it already.
 */
export async function untilComparison(
  db: Db,
  p: { orgId: string; propertyId: string; reportedAt: string },
  nowMs: number,
): Promise<number | null> {
  const [row] = await asSystem(db, p.orgId, (tx) =>
    rawRows<{ at: string | null }>(
      tx,
      sql`select settings->>'lastVerifiedAt' as at from property where id = ${p.propertyId}`,
    ),
  );
  const last = row?.at ? Date.parse(row.at) : Number.NaN;
  if (Number.isNaN(last)) return 0;
  if (last >= Date.parse(p.reportedAt)) return null;
  return Math.max(0, last + REPORTS_APART_MS - nowMs);
}
