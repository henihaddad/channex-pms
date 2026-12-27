import {
  DateRange,
  LocalDate,
  priceCurve,
  type CurveNight,
  type PricingRule,
  type RuleChange,
  type RuleSimulation,
  type SmartPricingMode,
  byText,
} from "@pms/core";
import {
  DEFAULT_YIELD,
  DrizzleYieldRepository,
  type YieldRunRecord,
  type YieldSummary,
} from "@pms/db";
import {
  loadYieldViews,
  planRails,
  planYield,
  runYield,
  simulateYield,
  switchYieldOff,
  type YieldActor,
  type YieldView,
} from "@pms/jobs";
import { ruleInput, type PreviewPlan } from "@/lib/smart-pricing";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Smart pricing as the console and the API see it (spec 06 §6.5): what the rules do now, what one
 * listing would look like under them, and the decisions a person takes. The rules themselves live
 * in @pms/core and the run in @pms/jobs; nothing here computes a price.
 */

/** How far the screens look: a year, so a summer rule shows its nights in December. */
const PREVIEW_NIGHTS = 365;
/** Listings priced while the person waits; the worker takes the rest within five minutes. */
const RUN_NOW = 25;

const by = async (ctx: ActorCtx): Promise<YieldActor> => ({
  sha256Hex: (await container()).sha256Hex,
  user: { id: ctx.userId },
  surface: "web",
});
const repoOf = (ctx: ActorCtx) => new DrizzleYieldRepository(ctx.tx, ctx.orgId);
const nowOf = async () => (await container()).clock.now().toString();

// ---- the overview -----------------------------------------------------------------------------

export interface PricingListing {
  id: string;
  title: string;
  currency: string;
  mode: SmartPricingMode;
  lastRunAt: string | null;
  lastError: string | null;
  /** What waits for a decision, from the last run. */
  summary: YieldSummary | null;
  /** Nights the rules price now, and by how much against the listing's own prices. */
  nights: number;
  differenceMinor: number;
  /** Nights a person chose to keep as they are. */
  pinned: number;
  /** Lowest and highest price of each base plan: its own, else the listing's. */
  limits: Array<{ floorMinor: number | null; ceilingMinor: number | null }>;
}

export interface PricingOverview {
  rules: Array<PricingRule & { nights: number }>;
  listings: PricingListing[];
  runs: YieldRunRecord[];
  holdHours: number | null;
}

export async function pricingOverview(ctx: ActorCtx): Promise<PricingOverview> {
  const repo = repoOf(ctx);
  const today = (await nowOf()).slice(0, 10);
  const properties = await repo.properties();
  const settings = await repo.settings();
  const plans = await repo.plans(properties.map((p) => p.id));
  const effect = await repo.effect(today);
  const perRule = await repo.nightsPerRule(today);
  const holds = [...settings.values()].map((s) => s.holdHours);
  return {
    rules: (await repo.rules()).map((r) => ({ ...r, nights: perRule.get(r.id) ?? 0 })),
    listings: properties.map((p) => {
      const s = settings.get(p.id) ?? { ...DEFAULT_YIELD, propertyId: p.id };
      const e = effect.get(p.id);
      return {
        id: p.id,
        title: p.title,
        currency: p.currency,
        mode: s.mode,
        lastRunAt: s.lastRunAt,
        lastError: s.lastError,
        summary: s.summary,
        nights: e?.nights ?? 0,
        differenceMinor: e?.differenceMinor ?? 0,
        pinned: e?.pinned ?? 0,
        limits: plans
          .filter((x) => x.propertyId === p.id)
          .map((x) => ({
            floorMinor: x.floorMinor ?? p.rails.floorMinor ?? null,
            ceilingMinor: x.ceilingMinor ?? p.rails.ceilingMinor ?? null,
          })),
      };
    }),
    runs: await repo.runs(8),
    holdHours: holds.length === 0 ? DEFAULT_YIELD.holdHours : holds[0]!,
  };
}

// ---- one listing ------------------------------------------------------------------------------

function previewPlans(view: YieldView, nowIso: string): PreviewPlan[] {
  const railsOf = planRails(view);
  const last = LocalDate.parse(view.today).plusDays(PREVIEW_NIGHTS).toString();
  return view.plans.map((p) => ({
    propertyId: view.property.id,
    title: view.property.title,
    currency: view.property.currency,
    ratePlanId: p.id,
    planTitle: p.title,
    roundTo: view.property.roundTo,
    rails: railsOf(p.id),
    holdHours: view.settings.holdHours,
    nowIso,
    nights: view.cells
      .filter((c) => c.ratePlanId === p.id && c.date < last)
      .map((c) => ({
        date: c.date,
        // only what a price is made of: restrictions stay on the calendar
        values: {
          ...(c.values.rate == null ? {} : { rate: c.values.rate }),
          ...(c.values.minStay == null ? {} : { minStay: c.values.minStay }),
          ...(c.values.stopSell ? { stopSell: true } : {}),
        },
        basis: c.basis,
        facts: view.facts.get(`${p.id}|${c.date}`) ?? null,
        editedAt: view.manualEditedAt.get(`${p.id}|${c.date}`) ?? null,
      })),
  }));
}

export interface ListingPricing {
  property: { id: string; title: string; currency: string };
  mode: SmartPricingMode;
  lastRunAt: string | null;
  lastError: string | null;
  holdHours: number | null;
  /** Whether there is a rule switched on at all. */
  hasRules: boolean;
  plans: Array<{
    id: string;
    title: string;
    floorMinor: number | null;
    ceilingMinor: number | null;
    /** The listing's limits, used where the plan has none. */
    listingFloorMinor: number | null;
    listingCeilingMinor: number | null;
    curve: CurveNight[];
  }>;
  /** What the rules would write if they ran now, over the whole horizon. */
  changes: RuleChange[];
  upliftMinor: number;
  runs: YieldRunRecord[];
}

/** Everything the review page shows: the curve, and what waits to be applied. */
export async function listingPricing(ctx: ActorCtx, propertyId: string): Promise<ListingPricing> {
  const c = await container();
  const repo = repoOf(ctx);
  const rules = await repo.rules();
  const [view] = await loadYieldViews(ctx.tx, ctx.orgId, [propertyId], c.clock, rules);
  if (!view) throw new HttpProblem(404, "not_found", "Listing not found");
  const nowIso = c.clock.now().toString();
  const plan = planYield(view, rules, nowIso);
  const previews = new Map(previewPlans(view, nowIso).map((p) => [p.ratePlanId, p]));
  const { rails } = view.property;
  return {
    property: {
      id: view.property.id,
      title: view.property.title,
      currency: view.property.currency,
    },
    mode: view.settings.mode,
    lastRunAt: view.settings.lastRunAt,
    lastError: view.settings.lastError,
    holdHours: view.settings.holdHours,
    hasRules: rules.some((r) => r.enabled),
    plans: view.plans.map((p) => ({
      id: p.id,
      title: p.title,
      floorMinor: p.floorMinor,
      ceilingMinor: p.ceilingMinor,
      listingFloorMinor: rails.floorMinor ?? null,
      listingCeilingMinor: rails.ceilingMinor ?? null,
      curve: priceCurve(ruleInput(previews.get(p.id)!, rules), p.id),
    })),
    changes: plan.changes,
    upliftMinor: plan.upliftMinor,
    runs: await repo.runs(6, propertyId),
  };
}

/** The last 90 days as the rules would have priced them (YR-3). */
export async function lookBack(ctx: ActorCtx, propertyId: string): Promise<RuleSimulation | null> {
  const { clock } = await container();
  return simulateYield(ctx.tx, ctx.orgId, propertyId, await repoOf(ctx).rules(), clock);
}

// ---- the editor --------------------------------------------------------------------------------

export interface RuleEditorView {
  rule: PricingRule | null;
  /** The other rules that are switched on: a night's price is what they make together. */
  others: PricingRule[];
  listings: Array<{ id: string; title: string }>;
  today: string;
  preview: PreviewPlan | null;
}

export async function ruleEditor(
  ctx: ActorCtx,
  input: { ruleId?: string | undefined; propertyId?: string | undefined },
): Promise<RuleEditorView> {
  const repo = repoOf(ctx);
  const rules = await repo.rules();
  const rule = input.ruleId ? (rules.find((r) => r.id === input.ruleId) ?? null) : null;
  if (input.ruleId && !rule) throw new HttpProblem(404, "not_found", "Rule not found");
  const listings = (await repo.properties()).map((p) => ({ id: p.id, title: p.title }));
  const shown =
    listings.find((p) => p.id === input.propertyId) ??
    listings.find((p) => rule?.propertyIds?.includes(p.id)) ??
    listings[0];
  return {
    rule,
    others: rules.filter((r) => r.enabled && r.id !== rule?.id),
    listings,
    today: (await nowOf()).slice(0, 10),
    preview: shown ? await previewOf(ctx, shown.id) : null,
  };
}

/** A listing's coming year for the editor's preview, with the city's numbers in case. */
export async function previewOf(ctx: ActorCtx, propertyId: string): Promise<PreviewPlan | null> {
  const { clock } = await container();
  const [view] = await loadYieldViews(
    ctx.tx,
    ctx.orgId,
    [propertyId],
    clock,
    [],
    PREVIEW_NIGHTS,
    true,
  );
  return view ? (previewPlans(view, clock.now().toString())[0] ?? null) : null;
}

// ---- decisions ---------------------------------------------------------------------------------

/** What happened right after a decision, for the line that says so. */
export interface RunNow {
  /** Nights whose price or minimum stay changed on sale. */
  changed: number;
  /** Nights waiting for somebody to apply them. */
  suggested: number;
  /** Listings the worker takes within five minutes. */
  later: number;
}

/** Run the rules at once where something has just changed, so the page shows the result of a click. */
export async function runNow(
  ctx: ActorCtx,
  propertyIds?: readonly string[],
  apply = false,
): Promise<RunNow> {
  const { clock } = await container();
  const repo = repoOf(ctx);
  const due = [...(await repo.settings(propertyIds)).values()]
    .filter((s) => s.mode !== "off" && (apply || s.dueAt !== null))
    .map((s) => s.propertyId)
    .sort(byText);
  const out: RunNow = { changed: 0, suggested: 0, later: Math.max(0, due.length - RUN_NOW) };
  const rules = await repo.rules();
  const actor = await by(ctx);
  const now = due.slice(0, RUN_NOW);
  for (const view of await loadYieldViews(ctx.tx, ctx.orgId, now, clock, rules)) {
    const r = await runYield(ctx.tx, ctx.orgId, view, rules, clock, actor, apply);
    if (r?.applied) out.changed += r.summary.nights;
    else if (r) out.suggested += r.summary.nights;
  }
  return out;
}

export async function saveRule(
  ctx: ActorCtx,
  rule: Pick<PricingRule, "id" | "name" | "condition" | "action" | "propertyIds">,
  isNew: boolean,
): Promise<RunNow> {
  const repo = repoOf(ctx);
  if (isNew) await repo.insertRule(rule, ctx.userId);
  else if (!(await repo.updateRule(rule)))
    throw new HttpProblem(404, "not_found", "Rule not found");
  await repo.markAllDue();
  return runNow(ctx);
}

export async function setRuleEnabled(ctx: ActorCtx, id: string, enabled: boolean): Promise<RunNow> {
  const repo = repoOf(ctx);
  if (!(await repo.setRuleEnabled(id, enabled)))
    throw new HttpProblem(404, "not_found", "Rule not found");
  await repo.markAllDue();
  return runNow(ctx);
}

export async function removeRule(ctx: ActorCtx, id: string): Promise<RunNow> {
  const repo = repoOf(ctx);
  await repo.archiveRule(id);
  await repo.markAllDue();
  return runNow(ctx);
}

/**
 * Off, suggest or automatic, for the given listings or for every one. Off is the kill switch
 * (YR-6): `restore` gives each night its own price back, otherwise the prices on sale stay.
 */
export async function setPricingMode(
  ctx: ActorCtx,
  propertyIds: readonly string[] | null,
  mode: SmartPricingMode,
  restore: boolean,
): Promise<RunNow> {
  const repo = repoOf(ctx);
  // only listings of this organization, whatever the form says
  const ids = (await repo.properties(propertyIds ?? undefined)).map((p) => p.id);
  if (mode === "off") {
    const { clock } = await container();
    const r = await switchYieldOff(ctx.tx, ctx.orgId, ids, clock, await by(ctx), restore);
    return { changed: restore ? r.nights : 0, suggested: 0, later: 0 };
  }
  await repo.setMode(ids, mode);
  return runNow(ctx, ids);
}

/** Hours a price set by hand is left alone, everywhere; null is for good (YR-5). */
export async function setHoldHours(ctx: ActorCtx, holdHours: number | null): Promise<RunNow> {
  const repo = repoOf(ctx);
  await repo.setHoldHours(
    (await repo.properties()).map((p) => p.id),
    holdHours,
  );
  return runNow(ctx);
}

/** The lowest and highest price of a listing's plans (YR-2). */
export async function setPriceLimits(
  ctx: ActorCtx,
  propertyId: string,
  limits: ReadonlyArray<{
    ratePlanId: string;
    floorMinor: number | null;
    ceilingMinor: number | null;
  }>,
): Promise<RunNow> {
  const repo = repoOf(ctx);
  const mine = new Set((await repo.plans([propertyId])).map((p) => p.id));
  for (const l of limits)
    if (mine.has(l.ratePlanId))
      await repo.setPriceLimits(l.ratePlanId, {
        floorMinor: l.floorMinor,
        ceilingMinor: l.ceilingMinor,
      });
  await repo.markDue([propertyId]);
  return runNow(ctx, [propertyId]);
}

/**
 * "Keep this price" on a range of nights, both ends included, or hand them back to the rules
 * (YR-5). Handing back takes effect now, so the nights show their new price when the page comes
 * back.
 */
export async function keepPrices(
  ctx: ActorCtx,
  propertyId: string,
  nights: ReadonlyArray<{ ratePlanId: string; date: string }>,
  keep: boolean,
): Promise<RunNow> {
  const repo = repoOf(ctx);
  await repo.pin(propertyId, nights, keep);
  await repo.markDue([propertyId]);
  return runNow(ctx, [propertyId]);
}

/** The nights of a line of the review, both ends included. */
export const nightsOf = (r: { ratePlanId: string; from: string; to: string }) =>
  [...DateRange.of(LocalDate.parse(r.from), LocalDate.parse(r.to).plusDays(1)).dates()].map(
    (d) => ({ ratePlanId: r.ratePlanId, date: d.toString() }),
  );
