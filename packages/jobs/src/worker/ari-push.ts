import type { AriCellStore, Clock, ConnectivityProvider, PendingAri } from "@pms/core";
import { AriStorePerCall, asSystem, rawRows, sql, type Db } from "@pms/db";
import { pushProperty, RetryLater, type CircuitBreaker, type RateLimiter } from "@pms/sync";
import type { Logger } from "@pms/runtime";
import { PUSH_TRIED_MS, queueLeftBehind } from "../ari-events.js";
import type { Lease } from "./lease.js";

export interface AriPushDeps {
  db: Db;
  provider: ConnectivityProvider;
  limiter: RateLimiter;
  breaker: CircuitBreaker;
  clock: Clock;
  log: Logger;
  lease: Lease;
  verifySampleRate?: number;
}

export interface AriPushJob {
  orgId: string;
  propertyId: string;
  /** When the push was asked for: one that cannot get through does not try for ever. */
  askedAt?: string;
}

/** What a processor may ask of the queue it runs on, whichever queue that is (BullMQ, Cloudflare Queues, the test SimQueue). */
export interface JobControl {
  id: string;
  /** Re-run this job after the delay instead of completing it. */
  delay(ms: number): Promise<void>;
}

/**
 * ari.push processor: one at a time per property, coalesced in the outbox, tried again later on a
 * throttle or an outage (spec 05 §5.4.4). After a quarter of an hour it gives its place in the
 * queue back: the nights stay pending, and `ari.sweep` asks for them again.
 */
export async function processAriPush(
  deps: AriPushDeps,
  data: AriPushJob,
  ctl: JobControl,
): Promise<void> {
  const { orgId, propertyId } = data;
  const key = `ari:lock:${propertyId}`;
  if (!(await deps.lease.acquire(key, 600_000))) {
    await ctl.delay(2_000);
    return;
  }
  try {
    const plans = await ratePlans(deps.db, orgId, propertyId);
    // While a property is being set up its calendar here is not the truth yet: a price somebody
    // changes meanwhile goes out with everything else, once setup says so (spec 05 §5.3).
    if (!plans.selling) {
      deps.log.info({ orgId, propertyId }, "ari.push.not_set_up");
      return;
    }
    const nights = new AriStorePerCall(deps.db, orgId);
    const summary = await pushProperty({
      orgId,
      propertyId,
      provider: deps.provider,
      store: plans.closing
        ? withRates(nights, () => false)
        : knownPlansOnly(propertyId, nights, plans, deps.log),
      limiter: deps.limiter,
      breaker: deps.breaker,
      clock: deps.clock,
      meta: { dedupeKey: `ari.push:${ctl.id}`, requestId: `job:${ctl.id}` },
      verifySampleRate: plans.closing ? 0 : (deps.verifySampleRate ?? 0.05),
      pricesFirst: plans.settingUp,
      ...(plans.timezone ? { today: deps.clock.today(plans.timezone).toString() } : {}),
      currencies: currenciesOf(plans),
      log: deps.log,
    });
    deps.log.info({ orgId, propertyId, ...summary }, "ari.push.done");
    // the sample read back differs: a night that was not sent a moment ago goes out again
    if (summary.driftCells > 0)
      await asSystem(deps.db, orgId, (tx) =>
        queueLeftBehind(tx, orgId, propertyId, deps.clock.now().epochMilliseconds, "check"),
      );
  } catch (e) {
    if (e instanceof RetryLater) {
      const tried = data.askedAt
        ? deps.clock.now().epochMilliseconds - Date.parse(data.askedAt)
        : 0;
      if (tried > PUSH_TRIED_MS) {
        deps.log.warn({ orgId, propertyId, reason: e.reason }, "ari.push.left_to_sweep");
        return;
      }
      deps.log.warn({ orgId, propertyId, delayMs: e.delayMs, reason: e.reason }, "ari.push.retry");
      await ctl.delay(e.delayMs);
      return;
    }
    throw e;
  } finally {
    await deps.lease.release(key);
  }
}

export interface PlanRows {
  timezone: string | null;
  /** Set up, and not put away since. */
  selling: boolean;
  /** Its first calendar is on its way: nothing was on sale through us before. */
  settingUp: boolean;
  /**
   * The account is closing (spec 12 §12.3). A night that is sold still closes on the other
   * channels. Prices stay as they are there: from now on they are for the host to change.
   */
  closing: boolean;
  rows: Array<{ id: string; currency: string; known: boolean }>;
}

/** The property's plans with their currency (read-back parsing) and provider id, plus its time zone (today). */
export async function ratePlans(db: Db, orgId: string, propertyId: string): Promise<PlanRows> {
  return asSystem(db, orgId, async (tx) => {
    const rows = await rawRows<{ id: string; currency: string; known: boolean }>(
      tx,
      sql`select id, currency, channex_rate_plan_id is not null as known from rate_plan where property_id = ${propertyId} and archived_at is null`,
    );
    const [prop] = await rawRows<Omit<PlanRows, "rows">>(
      tx,
      sql`select p.timezone, p.state in ('syncing', 'live') and p.archived_at is null as selling,
            p.state = 'syncing' as "settingUp", o.state = 'offboarding' as closing
          from property p join organization o on o.id = p.org_id where p.id = ${propertyId}`,
    );
    return {
      ...(prop ?? { timezone: null, selling: false, settingUp: false, closing: false }),
      rows,
    };
  });
}

/** The currency each plan's prices are read back in. */
export const currenciesOf = (plans: PlanRows): Record<string, string> =>
  Object.fromEntries(plans.rows.map((r) => [r.id, r.currency]));

/**
 * A rate plan added after setup finished has no provider id until the setup sweep
 * creates it; pushing its cells would make the provider refuse the whole batch and
 * hold every other plan hostage. Those cells stay pending and are pushed once the
 * plan exists. A comparison leaves out what the provider cannot have either: such a plan, and one
 * that was put away. Properties that were never provisioned (tests, fakes) are left alone.
 */
export function knownPlansOnly(
  propertyId: string,
  store: AriCellStore,
  plans: PlanRows,
  log: Logger,
): AriCellStore {
  const rows = plans.rows;
  const known = new Set(rows.filter((r) => r.known).map((r) => r.id));
  const unknown = rows.filter((r) => !r.known).map((r) => r.id);
  if (known.size === 0) return store;
  if (unknown.length > 0) log.warn({ propertyId, unknown }, "ari.push.plans_not_provisioned");
  return withRates(store, (ratePlanId) => known.has(ratePlanId));
}

/** The same nights, with the prices of these plans only; those of the others stay where they are. */
function withRates(store: AriCellStore, of: (ratePlanId: string) => boolean): AriCellStore {
  const there = <T extends { rate: Array<{ ratePlanId: string }> }>(cells: T): T => ({
    ...cells,
    rate: cells.rate.filter((c) => of(c.ratePlanId)),
  });
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === "loadPending")
        return async (id: string): Promise<PendingAri> => there(await target.loadPending(id));
      if (prop === "loadDesired")
        return async (...range: Parameters<AriCellStore["loadDesired"]>) =>
          there(await target.loadDesired(...range));
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}
