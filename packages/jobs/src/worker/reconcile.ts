import { AriStorePerCall, asSystem, rawRows, sql } from "@pms/db";
import { RetryLater, verify } from "@pms/sync";
import { queueLeftBehind } from "../ari-events.js";
import {
  currenciesOf,
  knownPlansOnly,
  ratePlans,
  type AriPushDeps,
  type JobControl,
} from "./ari-push.js";

export const RECONCILE_HORIZON_DAYS = 365;

export type ReconcileDeps = Omit<AriPushDeps, "lease" | "verifySampleRate">;

export interface ReconcileJob {
  orgId: string;
  propertyId: string;
  /** When it was asked for: a channel that is away is not asked for ever. */
  askedAt?: string;
}

/**
 * How long a check that was asked for still has to wait. The changes reported in one minute share a
 * check: it runs once that minute is over and sees all of them.
 */
export function untilMinuteEnds(askedAt: string, nowMs: number): number {
  return Math.max(0, (Math.floor(Date.parse(askedAt) / 60_000) + 1) * 60_000 - nowMs);
}

/**
 * Compare a property's calendar with the channel's copy (spec 05 §5.4.6): read back, compare, and
 * send again what the channel shows differently. Every night, on request, and when a webhook reports
 * a change that was not ours.
 */
export async function reconcileProperty(
  deps: ReconcileDeps,
  orgId: string,
  propertyId: string,
  jobId: string,
): Promise<number> {
  const plans = await ratePlans(deps.db, orgId, propertyId);
  // what a host changes on their channels while the account is closing is theirs to change
  if (plans.closing) return 0;
  const today = deps.clock.today(plans.timezone ?? "UTC");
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

/** A channel that is busy or away is asked again for this long; after that the next night asks. */
const COMPARE_TRIED_MS = 60 * 60_000;

/** ari.reconcile processor: the comparison, put off while the channel is busy or away. */
export async function processReconcile(
  deps: ReconcileDeps,
  { orgId, propertyId, askedAt }: ReconcileJob,
  ctl: JobControl,
): Promise<void> {
  try {
    await reconcileProperty(deps, orgId, propertyId, ctl.id);
  } catch (e) {
    if (!(e instanceof RetryLater)) throw e;
    const tried = askedAt ? deps.clock.now().epochMilliseconds - Date.parse(askedAt) : 0;
    const why = { orgId, propertyId, reason: e.reason };
    if (tried > COMPARE_TRIED_MS) {
      deps.log.warn(why, "ari.reconcile.given_up");
      return;
    }
    deps.log.warn({ ...why, delayMs: e.delayMs }, "ari.reconcile.later");
    await ctl.delay(e.delayMs);
  }
}
