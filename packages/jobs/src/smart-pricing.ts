import {
  Id,
  LocalDate,
  lookBack,
  learnSettings,
  MIN_PACE_NIGHTS,
  planSmartPrices,
  priceNights,
  settingsProblems,
  type Clock,
  type Crypto,
  type LearnedSettings,
  type LookBack,
  type PaceHistory,
  type PricedNight,
  type RestrictionValues,
  type SmartPlan,
  type SmartPricingSettings,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzlePropertyRepository,
  DrizzleRateImportRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type SmartNight,
  type SmartPricingPlan,
  type SmartRunSummary,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";
import { eachOrg } from "./each-org.js";

export interface SmartPricingDeps {
  db: Db;
  clock: Clock;
  crypto: Pick<Crypto, "sha256Hex">;
  log: Logger;
}

/** How far ahead nights are priced. Beyond a year there is nothing to learn from yet. */
export const SMART_HORIZON_DAYS = 365;
/** YR-3 looks at this many nights that have already happened. */
export const LOOK_BACK_DAYS = 90;

export interface SmartProposal {
  plan: SmartPricingPlan;
  today: string;
  states: SmartNight[];
  nights: PricedNight[];
  /** Whose booking pace is "usual": this listing's, the whole account's, or nobody's yet. */
  paceFrom: "property" | "account" | null;
  result: SmartPlan;
  summary: SmartRunSummary;
}

const average = (xs: readonly number[]): number | null =>
  xs.length === 0 ? null : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/** The property's own curve when it has enough nights behind it, otherwise the account's. */
export async function usualPace(
  tx: Tx,
  orgId: string,
  propertyId: string,
  today: string,
): Promise<{ pace: PaceHistory | null; from: SmartProposal["paceFrom"] }> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const own = await repo.pace(today, propertyId);
  if (own.nights >= MIN_PACE_NIGHTS && own.points[0]!.bookedBps > 0)
    return { pace: own, from: "property" };
  const all = await repo.pace(today);
  return all.nights >= MIN_PACE_NIGHTS && all.points[0]!.bookedBps > 0
    ? { pace: all, from: "account" }
    : { pace: null, from: null };
}

/**
 * Price a rate plan's open nights and work out the calendar changes, writing nothing. The
 * console calls it with unsaved settings for the live preview, the nightly run with the
 * saved ones: both see the same numbers because it is the same function.
 */
export async function proposeSmartPrices(
  tx: Tx,
  orgId: string,
  plan: SmartPricingPlan,
  opts: {
    nowIso: string;
    today: string;
    settings?: SmartPricingSettings;
    days?: number;
    only?: ReadonlySet<string>;
    handBack?: ReadonlySet<string>;
  },
): Promise<SmartProposal> {
  const settings = opts.settings ?? plan.settings;
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const to = LocalDate.parse(opts.today)
    .plusDays((opts.days ?? SMART_HORIZON_DAYS) - 1)
    .toString();
  const states = await repo.nights(plan, opts.today, to);
  const { pace, from: paceFrom } = await usualPace(tx, orgId, plan.propertyId, opts.today);
  const nights = priceNights(settings, states, {
    today: opts.today,
    currency: plan.currency,
    pace,
    nearby: await repo.nearby(plan, opts.today, to),
  });
  const { guardRails } = await new DrizzleRateImportRepository(tx, orgId).get(plan.propertyId);
  const result = planSmartPrices({
    ratePlanId: plan.ratePlanId,
    nights,
    current: new Map(
      states.map((s): [string, RestrictionValues] => [
        s.date,
        {
          ...(s.rateMinor === undefined ? {} : { rate: s.rateMinor }),
          ...(s.minStay === undefined ? {} : { minStay: s.minStay }),
        },
      ]),
    ),
    handEditedAt: new Map(
      states.flatMap((s) => (s.handEditedAt ? [[s.date, s.handEditedAt] as const] : [])),
    ),
    keepSince: plan.startedAt,
    usualMinStay: new Map(
      states.flatMap((s) => (s.usualMinStay ? [[s.date, s.usualMinStay] as const] : [])),
    ),
    guardRails,
    nowIso: opts.nowIso,
    today: opts.today,
    ...(opts.only ? { only: opts.only } : {}),
    ...(opts.handBack ? { handBack: opts.handBack } : {}),
  });
  const soon = nights
    .map((n, i) => ({ n, now: states[i]!.rateMinor }))
    .filter((x) => x.n.status === "open")
    .slice(0, 30);
  return {
    plan,
    today: opts.today,
    states,
    nights,
    paceFrom,
    result,
    summary: {
      changed: result.changes.length,
      kept: result.kept.length,
      refused: result.refused.length,
      openNights: soon.length,
      nowAverageMinor: average(soon.flatMap((x) => (x.now === undefined ? [] : [x.now]))),
      rulesAverageMinor: average(soon.map((x) => x.n.priceMinor)),
    },
  };
}

/** Write a proposal through the ordinary calendar path: one undoable operation, then the push. */
export async function applySmartPrices(
  tx: Tx,
  orgId: string,
  proposal: SmartProposal,
  by: { userId?: string; nowIso: string },
): Promise<{ operationId: string | null; changed: number }> {
  const { plan, result } = proposal;
  if (result.changes.length === 0) return { operationId: null, changed: 0 };
  const repo = new DrizzlePropertyRepository(tx, orgId);
  await repo.applyRateCells(plan.propertyId, result.changes, "smart_pricing", by.userId);
  const operationId = Id.next();
  await repo.insertBulkOperation({
    id: operationId,
    propertyId: plan.propertyId,
    input: {
      kind: "smart_pricing",
      ratePlanId: plan.ratePlanId,
      settingsVersion: plan.version,
      nights: result.changes.length,
    },
    cellCount: result.changes.length,
    inverse: result.inverse,
    ...(by.userId ? { createdBy: by.userId } : {}),
  });
  await new DrizzleSmartPricingRepository(tx, orgId).saveExplanations(
    plan,
    plan.version,
    result.explanations,
    by.nowIso,
  );
  await queueAriPush(tx, orgId, plan.propertyId, Date.parse(by.nowIso), "smart_pricing");
  return { operationId, changed: result.changes.length };
}

/** YR-3: the last 90 nights, next to what these rules would have asked for them. */
export async function smartLookBack(
  tx: Tx,
  orgId: string,
  plan: SmartPricingPlan,
  settings: SmartPricingSettings,
  today: string,
): Promise<LookBack> {
  const day = LocalDate.parse(today);
  const past = await new DrizzleSmartPricingRepository(tx, orgId).past(
    plan,
    day.minusDays(LOOK_BACK_DAYS).toString(),
    day.minusDays(1).toString(),
  );
  // nights before the listing took bookings say nothing about its price
  const first = past.findIndex((n) => n.booked > 0 || n.askedMinor !== null);
  return lookBack(settings, first < 0 ? [] : past.slice(first), plan.currency);
}

/** A first set of numbers read from the prices already in use; null for an empty calendar. */
export async function learnSmartPricing(
  tx: Tx,
  orgId: string,
  plan: SmartPricingPlan,
  today: string,
): Promise<LearnedSettings | null> {
  const points = await new DrizzleSmartPricingRepository(tx, orgId).pricePoints(plan, today);
  return learnSettings({ ...points, currency: plan.currency });
}

export interface SmartRunResult extends SmartRunSummary {
  ratePlanId: string;
  propertyId: string;
  mode: SmartPricingSettings["mode"];
}

/**
 * Re-price the rate plans that have smart pricing on: every night, and again whenever a
 * booking comes in, changes or is cancelled (YR-1). Automatic plans are written; the others
 * only have their suggestions counted, so the console can say how many are waiting (YR-4).
 * The property's automation switch stops all of it (YR-6), and so does a rate import that
 * was switched to automatic afterwards: two engines on the same nights undo each other.
 */
export async function runSmartPricing(
  deps: SmartPricingDeps,
  orgId: string,
  propertyId?: string,
): Promise<SmartRunResult[]> {
  const plans = await asSystem(deps.db, orgId, (tx) =>
    new DrizzleSmartPricingRepository(tx, orgId).plans(propertyId ? { propertyId } : {}),
  );
  const out: SmartRunResult[] = [];
  for (const plan of plans) {
    const { mode } = plan.settings;
    if (mode === "off" || settingsProblems(plan.settings).length > 0) continue;
    const nowIso = deps.clock.now().toString();
    const today = deps.clock.today(plan.timezone).toString();
    const base = { ratePlanId: plan.ratePlanId, propertyId: plan.propertyId, mode };
    try {
      const run = await asSystem(deps.db, orgId, async (tx): Promise<SmartRunSummary> => {
        const proposal = await proposeSmartPrices(tx, orgId, plan, { nowIso, today });
        const repo = new DrizzleSmartPricingRepository(tx, orgId);
        const stopped = await standDown(tx, orgId, plan.propertyId);
        const summary: SmartRunSummary = {
          ...proposal.summary,
          ...(stopped ? { error: stopped } : {}),
        };
        if (mode === "automatic" && !stopped) {
          const { operationId } = await applySmartPrices(tx, orgId, proposal, { nowIso });
          if (operationId) {
            summary.operationId = operationId;
            await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
              orgId,
              actor: { type: "automation", id: "smart_pricing" },
              action: "rate.smart_pricing",
              subject: { kind: "rate_plan", id: plan.ratePlanId },
              after: {
                nights: summary.changed,
                kept: summary.kept,
                refused: summary.refused,
                settingsVersion: plan.version,
                operationId,
              },
              surface: "worker",
              occurredAt: nowIso,
            } as Parameters<DrizzleAuditWriter["append"]>[0]);
          }
        }
        await repo.recordRun(plan.ratePlanId, nowIso, summary);
        return summary;
      });
      out.push({ ...base, ...run });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      deps.log.error({ ...base, err: error }, "smart_pricing.failed");
      const failed: SmartRunSummary = {
        changed: 0,
        kept: 0,
        refused: 0,
        openNights: 0,
        nowAverageMinor: null,
        rulesAverageMinor: null,
        error,
      };
      await asSystem(deps.db, orgId, (tx) =>
        new DrizzleSmartPricingRepository(tx, orgId).recordRun(plan.ratePlanId, nowIso, failed),
      );
      out.push({ ...base, ...failed });
    }
  }
  return out;
}

/** Why nothing may write this property's prices by itself just now, if there is a reason. */
async function standDown(
  tx: Tx,
  orgId: string,
  propertyId: string,
): Promise<"paused" | "rate_import" | null> {
  // the switch the inbox automation uses too: on means nothing runs by itself
  const [r] = await rawRows<{ paused: boolean | null }>(
    tx,
    sql`select (settings->>'automation_kill_switch')::boolean as paused from property where id = ${propertyId}`,
  );
  if (r?.paused) return "paused";
  const imports = await new DrizzleRateImportRepository(tx, orgId).get(propertyId);
  return imports.enabled && imports.autoApply ? "rate_import" : null;
}

/** The nightly sweep over every account that uses smart pricing. */
export async function runAllSmartPricing(deps: SmartPricingDeps): Promise<SmartRunResult[]> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from smart_pricing where settings->>'mode' in ('suggest', 'automatic')`,
    ),
  );
  const done = await eachOrg(
    deps.log,
    "smart_pricing.nightly",
    orgs.map((o) => o.id),
    (orgId) => runSmartPricing(deps, orgId),
  );
  return done.flat();
}
