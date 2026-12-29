import {
  earnings,
  Id,
  learnDemand,
  LocalDate,
  planSmartPricing,
  replay,
  startingBase,
  type Clock,
  type DemandModel,
  type DemandNight,
  type LeadRow,
  type RateCell,
  type ReplayResult,
  type SmartEarnings,
  type SmartPlan,
  type SmartPricingSettings,
} from "@pms/core";
import {
  asSystem,
  DrizzleAnalyticsRepository,
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type SmartPlanRow,
  type SuggestionRow,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { queueAriPush } from "./ari-events.js";

/**
 * Smart pricing (spec 06 §6.5c). Everything the engine needs is read here, everything it
 * decides is written here, and every price goes out by the same path as a bulk edit: version
 * bump, undo record, push queue. Nothing in this file talks to a channel or to a data vendor.
 */
export interface SmartPricingDeps {
  db: Db;
  clock: Clock;
  log: Logger;
}

/** `rate_day.source` for a price of ours, whether autopilot or a person applied it. */
export const SMART_SOURCE = "smart_pricing";
/** Fewer places than this in a city are not a market; then the whole portfolio is. */
const MARKET_PLACES = 3;
/** More of the host's other places than this teach the model nothing new. */
const MAX_OTHERS = 40;

/** What one organization's bookings say, read once and shared by every plan of a run. */
export interface PricingContext {
  plans: SmartPlanRow[];
  history: ReadonlyMap<string, DemandNight[]>;
  leads: readonly LeadRow[];
  before: string;
}

/** Read the organization's history up to (not including) a day. */
export async function pricingContext(
  tx: Tx,
  orgId: string,
  before: string,
): Promise<PricingContext> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const plans = await repo.plans();
  const history = await repo.history(before);
  const leads = await repo.leads(before);
  return { plans, history, leads, before };
}

/** The host's places in the same city, or all of them when the city has too few. */
function marketOf(ctx: PricingContext, plan: SmartPlanRow): string[] {
  const all = [...new Set(ctx.plans.map((p) => p.propertyId))];
  if (!plan.city) return all;
  const city = plan.city.toLowerCase();
  const near = [
    ...new Set(ctx.plans.filter((p) => p.city?.toLowerCase() === city).map((p) => p.propertyId)),
  ];
  return near.length >= MARKET_PLACES ? near : all;
}

/** Learn the demand of one plan's room type: its own nights first, the market's as a fallback. */
export function demandFor(ctx: PricingContext, plan: SmartPlanRow, until?: string): DemandModel {
  const cut = (nights: readonly DemandNight[]) =>
    until === undefined ? nights : nights.filter((n) => n.date < until);
  const near = new Set(marketOf(ctx, plan));
  const others = ctx.plans
    .filter((p) => p.roomTypeId !== plan.roomTypeId)
    // the same city first, then the rest, each room type once
    .sort((a, b) => Number(near.has(b.propertyId)) - Number(near.has(a.propertyId)))
    .map((p) => p.roomTypeId);
  return learnDemand({
    own: cut(ctx.history.get(plan.roomTypeId) ?? []),
    others: [...new Set(others)].slice(0, MAX_OTHERS).map((id) => cut(ctx.history.get(id) ?? [])),
    leads: ctx.leads,
  });
}

/** One plan, priced for its window. Reads only; `settings` may be ones the host has not saved yet. */
export async function computePlan(
  tx: Tx,
  orgId: string,
  ctx: PricingContext,
  plan: SmartPlanRow,
  settings: SmartPricingSettings,
  at: { today: string; nowIso: string },
): Promise<{ plan: SmartPlan; model: DemandModel } | null> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const horizon = await repo.horizon(plan.ratePlanId);
  if (!horizon || horizon < at.today) return null;
  const wanted = LocalDate.parse(at.today)
    .plusDays(settings.windowDays - 1)
    .toString();
  const to = wanted < horizon ? wanted : horizon;
  const model = demandFor(ctx, plan);
  const nights = await repo.nights(plan, at.today, to, plan.enabledAt);
  const market = await repo.market(marketOf(ctx, plan), at.today, to);
  const seasons = await repo.seasons(plan.propertyId);
  const out = planSmartPricing({
    ratePlanId: plan.ratePlanId,
    today: at.today,
    nowIso: at.nowIso,
    currency: plan.currency,
    rounding: plan.rounding,
    country: plan.country,
    settings,
    model,
    seasons,
    nights,
    market,
  });
  return out ? { plan: out, model } : null;
}

export interface SmartRun {
  ratePlanId: string;
  propertyId: string;
  mode: SmartPricingSettings["mode"];
  suggested: number;
  applied: number;
  error?: string;
}

/**
 * Price some plans again and store what the engine thinks; on autopilot, put it on the
 * calendar too. In the caller's transaction, so saving settings and seeing their effect is one step.
 */
export async function refreshPlans(
  tx: Tx,
  orgId: string,
  clock: Clock,
  f: { propertyId?: string; ratePlanId?: string } = {},
): Promise<SmartRun[]> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const active = await repo.plans({ ...f, active: true });
  if (active.length === 0) return [];
  const nowIso = clock.now().toString();
  const ctx = await pricingContext(tx, orgId, (await portfolioToday(tx, orgId, clock)).toString());
  const runs: SmartRun[] = [];
  for (const plan of active) {
    const today = clock.today(plan.timezone).toString();
    const done = await computePlan(tx, orgId, ctx, plan, plan.settings, { today, nowIso });
    const run: SmartRun = {
      ratePlanId: plan.ratePlanId,
      propertyId: plan.propertyId,
      mode: plan.settings.mode,
      suggested: done?.plan.summary.move ?? 0,
      applied: 0,
    };
    if (!done) {
      await repo.recordRun(plan.ratePlanId, nowIso, "no_prices");
      runs.push({ ...run, error: "no_prices" });
      continue;
    }
    await repo.storeRun(plan, plan.version, done.plan.nights, nowIso);
    if (plan.settings.mode === "autopilot" && done.plan.changes.length > 0) {
      await writePrices(tx, orgId, plan, done.plan.changes, done.plan.inverse, {
        by: null,
        nowIso,
        kind: "autopilot",
        version: plan.version,
      });
      run.applied = done.plan.changes.length;
    }
    await repo.recordRun(plan.ratePlanId, nowIso, null);
    runs.push(run);
  }
  return runs;
}

/** Through the ARI path with an undo record, then remembered as ours. Returns the undo's id. */
async function writePrices(
  tx: Tx,
  orgId: string,
  plan: Pick<SmartPlanRow, "ratePlanId" | "propertyId">,
  changes: readonly RateCell[],
  inverse: readonly RateCell[],
  how: { by: string | null; nowIso: string; kind: "autopilot" | "accepted"; version: number },
): Promise<string> {
  const properties = new DrizzlePropertyRepository(tx, orgId);
  await properties.applyRateCells(plan.propertyId, changes, SMART_SOURCE, how.by ?? undefined);
  const id = Id.next();
  await properties.insertBulkOperation({
    id,
    propertyId: plan.propertyId,
    // YR-7: which settings priced these nights, and whether a person or autopilot said yes
    input: {
      kind: SMART_SOURCE,
      ratePlanId: plan.ratePlanId,
      how: how.kind,
      settingsVersion: how.version,
    },
    cellCount: changes.length,
    inverse: [...inverse],
    ...(how.by === null ? {} : { createdBy: how.by }),
  });
  const before = new Map<string, number>();
  for (const c of inverse)
    if (c.values.minStay !== undefined && c.values.minStay !== null)
      before.set(c.date, c.values.minStay);
  await new DrizzleSmartPricingRepository(tx, orgId).markApplied(
    plan.ratePlanId,
    changes.map((c) => c.date),
    how.by,
    how.nowIso,
    before,
  );
  await queueAriPush(tx, orgId, plan.propertyId, Date.parse(how.nowIso), SMART_SOURCE);
  return id;
}

export interface AcceptedPrices {
  nights: number;
  /** One undo per property touched, for the console's Undo. */
  undo: Array<{ id: string; propertyId: string }>;
}

/**
 * A person pressed Apply: put the open suggestions on the calendar, all of them or only some
 * nights. A night whose price has moved since the suggestion was made is left alone: the
 * person said yes to €120 → €142, not to whatever it is now.
 */
export async function acceptSuggestions(
  tx: Tx,
  orgId: string,
  clock: Clock,
  f: {
    from?: string;
    to?: string;
    ratePlanIds?: readonly string[];
    propertyIds?: readonly string[];
    dates?: readonly string[];
  },
  userId: string,
): Promise<AcceptedPrices> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const dates = f.dates ? new Set(f.dates) : null;
  const nowIso = clock.now().toString();
  const open = (
    await repo.suggestions({
      nowIso,
      ...(f.from ? { from: f.from } : {}),
      ...(f.to ? { to: f.to } : {}),
      ...(f.ratePlanIds ? { ratePlanIds: f.ratePlanIds } : {}),
      ...(f.propertyIds ? { propertyIds: f.propertyIds } : {}),
      states: ["open"],
    })
  ).filter((r) => !dates || dates.has(r.date));
  const byPlan = new Map<string, SuggestionRow[]>();
  for (const r of open) byPlan.set(r.ratePlanId, [...(byPlan.get(r.ratePlanId) ?? []), r]);
  const plans = new Map((await repo.plans()).map((p) => [p.ratePlanId, p]));
  const out: AcceptedPrices = { nights: 0, undo: [] };
  for (const [ratePlanId, rows] of byPlan) {
    const plan = plans.get(ratePlanId);
    if (!plan) continue;
    const now = new Map(
      (
        await new DrizzlePropertyRepository(tx, orgId).rateCells(
          ratePlanId,
          rows[0]!.date,
          rows.at(-1)!.date,
        )
      ).map((c) => [c.date, c.values]),
    );
    const changes: RateCell[] = [];
    const inverse: RateCell[] = [];
    for (const r of rows) {
      const cur = now.get(r.date) ?? {};
      if ((cur.rate ?? null) !== r.currentMinor) continue;
      const stay = r.minStay !== null && r.minStay !== (cur.minStay ?? 1) ? r.minStay : null;
      changes.push({
        ratePlanId,
        date: r.date,
        values: { rate: r.priceMinor, ...(stay === null ? {} : { minStay: stay }) },
      });
      inverse.push({
        ratePlanId,
        date: r.date,
        values: {
          ...(cur.rate === undefined ? {} : { rate: cur.rate }),
          ...(stay === null ? {} : { minStay: cur.minStay ?? 1 }),
        },
      });
    }
    if (changes.length === 0) continue;
    const id = await writePrices(tx, orgId, plan, changes, inverse, {
      by: userId,
      nowIso,
      kind: "accepted",
      version: plan.version,
    });
    out.nights += changes.length;
    out.undo.push({ id, propertyId: plan.propertyId });
  }
  return out;
}

/**
 * YR-6: stop, at once. With `restore`, the prices from before come back on every unsold night
 * we changed; without it, today's prices stay as they are and are the host's again.
 */
export async function stopSmartPricing(
  tx: Tx,
  orgId: string,
  clock: Clock,
  f: { propertyId?: string; ratePlanId?: string; restore: boolean },
  userId: string,
): Promise<{ plans: number; restored: number }> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const nowIso = clock.now().toString();
  let restored = 0;
  const plans = await repo.plans({
    active: true,
    ...(f.propertyId ? { propertyId: f.propertyId } : {}),
    ...(f.ratePlanId ? { ratePlanId: f.ratePlanId } : {}),
  });
  for (const plan of plans) {
    const today = clock.today(plan.timezone).toString();
    if (f.restore) {
      const cells = await repo.toRestore(plan.ratePlanId, today);
      if (cells.length > 0) {
        const properties = new DrizzlePropertyRepository(tx, orgId);
        const now = new Map(
          (await properties.rateCells(plan.ratePlanId, cells[0]!.date, cells.at(-1)!.date)).map(
            (c) => [c.date, c.values],
          ),
        );
        await properties.applyRateCells(plan.propertyId, cells, "smart_pricing_off", userId);
        await properties.insertBulkOperation({
          id: Id.next(),
          propertyId: plan.propertyId,
          input: { kind: "smart_pricing_off", ratePlanId: plan.ratePlanId },
          cellCount: cells.length,
          inverse: cells.map((c) => {
            const v = now.get(c.date) ?? {};
            return {
              ratePlanId: plan.ratePlanId,
              date: c.date,
              values: {
                ...(c.values.rate === undefined ? {} : { rate: v.rate ?? c.values.rate }),
                ...(c.values.minStay === undefined ? {} : { minStay: v.minStay ?? 1 }),
              },
            };
          }),
          createdBy: userId,
        });
        await queueAriPush(tx, orgId, plan.propertyId, Date.parse(nowIso), "smart_pricing_off");
        restored += cells.length;
      }
    }
    await repo.forget(plan.ratePlanId, today);
    await repo.save(plan, { ...plan.settings, mode: "off" }, userId, nowIso);
  }
  return { plans: plans.length, restored };
}

/** YR-3: the last 90 nights again, with the engine at the wheel. Reads only. */
export async function replayPlan(
  tx: Tx,
  orgId: string,
  ctx: PricingContext,
  plan: SmartPlanRow,
  settings: SmartPricingSettings,
  today: string,
  days = 90,
): Promise<(ReplayResult & { basis: DemandModel["basis"]; from: string }) | null> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const from = LocalDate.parse(today).minusDays(days).toString();
  const to = LocalDate.parse(today).minusDays(1).toString();
  const own = (ctx.history.get(plan.roomTypeId) ?? []).filter(
    (n) => n.date >= from && n.date <= to,
  );
  if (own.length === 0) return null;
  // learned from what came before the replayed nights, so the engine cannot peek at them
  const model = demandFor(ctx, plan, from);
  const rates = await new DrizzlePropertyRepository(tx, orgId).rateCells(plan.ratePlanId, from, to);
  const offered = new Map(rates.map((c) => [c.date, c.values.rate ?? null]));
  const base =
    settings.baseMinor ??
    startingBase(
      model,
      own.filter((n) => n.sold > 0).map((n) => Math.round(n.revenueMinor / n.sold)),
      plan.currency,
    )?.minor;
  if (!base) return null;
  const near = marketOf(ctx, plan);
  const around = await repo.market(
    near,
    LocalDate.parse(from).minusDays(3).toString(),
    LocalDate.parse(to).plusDays(3).toString(),
  );
  const sold = await repo.soldNights(
    near,
    LocalDate.parse(from).minusDays(3).toString(),
    LocalDate.parse(to).plusDays(3).toString(),
  );
  const result = replay({
    currency: plan.currency,
    rounding: plan.rounding,
    country: plan.country,
    settings,
    baseMinor: base,
    model,
    units: plan.units,
    stays: sold.filter((s) => s.roomTypeId === plan.roomTypeId && s.date >= from && s.date <= to),
    empty: own
      .filter((n) => n.available > n.sold)
      .map((n) => ({ date: n.date, offeredMinor: offered.get(n.date) ?? null })),
    market: {
      available: new Map([...around].map(([d, m]) => [d, m.available])),
      booked: sold,
    },
  });
  return { ...result, basis: model.basis, from };
}

/** What smart pricing earned per plan since it was switched on, from bookings (spec 06 §6.5c). */
export async function smartEarnings(
  tx: Tx,
  orgId: string,
  ratePlanIds?: readonly string[],
): Promise<Map<string, SmartEarnings>> {
  const rows = await new DrizzleSmartPricingRepository(tx, orgId).sold(
    ratePlanIds ? { ratePlanIds } : {},
  );
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.ratePlanId, [...(by.get(r.ratePlanId) ?? []), r]);
  return new Map([...by].map(([id, nights]) => [id, earnings(nights)]));
}

/**
 * The nightly run, and the run after a booking comes or goes (YR-1): each organization in its
 * own transaction, so one tenant's trouble is not another's. Suggestions waiting for a person
 * raise one alert a day per property.
 */
export async function runSmartPricing(
  deps: SmartPricingDeps,
  scope?: { orgId: string; propertyId?: string },
): Promise<SmartRun[]> {
  const orgs = scope
    ? [scope.orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select distinct org_id from smart_pricing where mode <> 'off'`,
          ),
        )
      ).map((r) => r.org_id);
  const out: SmartRun[] = [];
  for (const orgId of orgs) {
    try {
      const runs = await asSystem(deps.db, orgId, async (tx) => {
        const done = await refreshPlans(
          tx,
          orgId,
          deps.clock,
          scope?.propertyId ? { propertyId: scope.propertyId } : {},
        );
        if (!scope) await raiseTips(tx, orgId, deps.clock);
        return done;
      });
      out.push(...runs);
      if (runs.length > 0)
        deps.log.info(
          {
            orgId,
            plans: runs.length,
            suggested: runs.reduce((a, r) => a + r.suggested, 0),
            applied: runs.reduce((a, r) => a + r.applied, 0),
          },
          "smart_pricing.run",
        );
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      deps.log.error({ orgId, err }, "smart_pricing.failed");
      await asSystem(deps.db, orgId, async (tx) => {
        const repo = new DrizzleSmartPricingRepository(tx, orgId);
        for (const p of await repo.plans({ active: true }))
          await repo.recordRun(p.ratePlanId, deps.clock.now().toString(), "failed");
      });
    }
  }
  return out;
}

/** Is any of this property's plans under smart pricing? Asked on every booking, so it is one cheap read. */
export async function smartPricingWatches(
  db: Db,
  orgId: string,
  propertyId: string,
): Promise<boolean> {
  const rows = await asSystem(db, orgId, (tx) =>
    rawRows<{ n: number }>(
      tx,
      sql`select 1 as n from smart_pricing where property_id = ${propertyId} and mode <> 'off' limit 1`,
    ),
  );
  return rows.length > 0;
}

/**
 * One alert per property with prices waiting for a yes, never one per night (ALRT-1), and none
 * once nothing waits any more.
 */
async function raiseTips(tx: Tx, orgId: string, clock: Clock): Promise<void> {
  const repo = new DrizzleSmartPricingRepository(tx, orgId);
  const totals = await repo.totals(clock.now().toString());
  const plans = (await repo.plans({ active: true })).filter((p) => p.settings.mode === "suggest");
  const byProperty = new Map<string, { title: string; open: number; value: number }>();
  for (const p of plans) {
    const t = totals.get(p.ratePlanId);
    if (!t || t.open === 0) continue;
    const had = byProperty.get(p.propertyId) ?? { title: p.propertyTitle, open: 0, value: 0 };
    byProperty.set(p.propertyId, {
      title: had.title,
      open: had.open + t.open,
      value: had.value + t.openValueMinor,
    });
  }
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  await alerts.resolveStale("price_tips", [...byProperty.keys()]);
  await alerts.raise(
    [...byProperty].map(([propertyId, t]) => ({
      type: "price_tips" as const,
      propertyId,
      key: propertyId,
      severity: "info" as const,
      title: `${t.title}: ${String(t.open)} price ${t.open === 1 ? "tip" : "tips"}`,
      detail: "Smart pricing suggests other prices for these nights. Each one says why.",
      link: `/calendar/pricing?propertyId=${propertyId}`,
      params: { place: t.title, count: t.open },
    })),
    (await portfolioToday(tx, orgId, clock)).toString(),
  );
}
