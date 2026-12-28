import {
  DEFAULT_SMART_PRICING,
  LocalDate,
  parseSmartPricing,
  settingsProblems,
  type LearnedSettings,
  type PaceHistory,
  type PastNight,
  type PricingGuardRails,
  type PricingMode,
  type SmartPricingSettings,
} from "@pms/core";
import {
  applySmartPrices,
  learnSmartPricing,
  LOOK_BACK_DAYS,
  proposeSmartPrices,
  SMART_HORIZON_DAYS,
  usualPace,
  type SmartProposal,
} from "@pms/jobs";
import {
  DrizzleRateImportRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  sql,
  type SmartNight,
  type SmartPricingPlan,
  type SmartRunSummary,
} from "@pms/db";
import type { ActorCtx } from "./with-permission";
import { undoOperation } from "./ari";
import { container } from "./container";
import { HttpProblem } from "./errors";

/**
 * Smart pricing for the console and the API (spec 06 §6.5). The arithmetic is in
 * `packages/core`, the reads and writes in `packages/jobs`; this file only binds them to the
 * signed-in person, so the page, the REST call and the MCP tool all do the same thing.
 */

const repo = (ctx: ActorCtx) => new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId);

/** Now, and the property's own date (a night is priced by the calendar of the place it is in). */
async function clockOf(timezone: string): Promise<{ nowIso: string; today: string }> {
  const { clock } = await container();
  return { nowIso: clock.now().toString(), today: clock.today(timezone).toString() };
}

/** "Chiado Loft", or "Casa Alfama · Double room" where a property sells more than one thing. */
export const listingName = (p: SmartPricingPlan): string =>
  p.plansAtProperty === 1
    ? p.propertyTitle
    : `${p.propertyTitle} · ${p.roomTypeTitle === p.propertyTitle ? p.ratePlanTitle : p.roomTypeTitle}`;

/** The rate plan, only when it belongs to the property the permission was checked for. */
export async function smartPlan(
  ctx: ActorCtx,
  propertyId: string,
  ratePlanId: string,
): Promise<SmartPricingPlan> {
  const plan = (await repo(ctx).plans({ propertyId })).find((p) => p.ratePlanId === ratePlanId);
  if (!plan)
    throw new HttpProblem(
      404,
      "not_found",
      "No such rate plan in this property",
      "A rate plan derived from another one follows it and has no smart pricing of its own.",
    );
  return plan;
}

export interface ApplyResult {
  changed: number;
  kept: number;
  refused: number;
  /** Undo this with POST /api/v1/ari/bulk/:id/undo. */
  operationId: string | null;
}

/** Work out the prices and write them, whole or only for the nights that were ticked. */
export async function applySmartPricing(
  ctx: ActorCtx,
  plan: SmartPricingPlan,
  opts: { dates?: readonly string[]; handBack?: boolean } = {},
): Promise<ApplyResult> {
  assertReady(plan.settings);
  const at = await clockOf(plan.timezone);
  const only = opts.dates ? new Set(opts.dates) : undefined;
  const proposal = await proposeSmartPrices(ctx.tx, ctx.orgId, plan, {
    ...at,
    ...(only ? { only } : {}),
    ...(only && opts.handBack ? { handBack: only } : {}),
  });
  const { operationId, changed } = await applySmartPrices(ctx.tx, ctx.orgId, proposal, {
    userId: ctx.userId,
    nowIso: at.nowIso,
  });
  // what is still waiting is counted after the write, so the overview never shows applied work
  const left = await proposeSmartPrices(ctx.tx, ctx.orgId, plan, at);
  await repo(ctx).recordRun(plan.ratePlanId, at.nowIso, {
    ...left.summary,
    ...(plan.settings.mode === "automatic" ? { changed } : {}),
    ...(operationId ? { operationId } : {}),
  });
  const { kept, refused } = proposal.summary;
  return { changed, kept, refused, operationId };
}

/** Take a run back, then count again what is waiting: the undone nights are suggestions again. */
export async function undoSmartPricing(
  ctx: ActorCtx,
  propertyId: string,
  operationId: string,
): Promise<{ nights: number }> {
  const { cellCount } = await undoOperation(ctx, operationId, propertyId);
  for (const plan of await repo(ctx).plans({ propertyId })) {
    if (plan.settings.mode === "off" || settingsProblems(plan.settings).length > 0) continue;
    const at = await clockOf(plan.timezone);
    const { summary } = await proposeSmartPrices(ctx.tx, ctx.orgId, plan, at);
    await repo(ctx).recordRun(plan.ratePlanId, at.nowIso, summary);
  }
  return { nights: cellCount };
}

function assertReady(settings: SmartPricingSettings): void {
  const [problem] = settingsProblems(settings);
  if (problem)
    throw new HttpProblem(422, `smart_pricing.${problem}`, "Smart pricing is not set up yet");
}

/** Save the numbers. Automatic takes over at once; Suggest only counts what it would change. */
export async function saveSmartPricing(
  ctx: ActorCtx,
  plan: SmartPricingPlan,
  raw: unknown,
): Promise<ApplyResult> {
  const settings = parseSmartPricing(raw);
  if (settings.mode !== "off") assertReady(settings);
  if (settings.mode === "automatic") await assertNoOtherEngine(ctx, plan.propertyId);
  const at = await clockOf(plan.timezone);
  await repo(ctx).save({
    ratePlanId: plan.ratePlanId,
    propertyId: plan.propertyId,
    settings,
    userId: ctx.userId,
    nowIso: at.nowIso,
  });
  const saved = await smartPlan(ctx, plan.propertyId, plan.ratePlanId);
  if (settings.mode === "automatic") return applySmartPricing(ctx, saved);
  if (settings.mode === "off") return { changed: 0, kept: 0, refused: 0, operationId: null };
  const { summary } = await proposeSmartPrices(ctx.tx, ctx.orgId, saved, at);
  await repo(ctx).recordRun(plan.ratePlanId, at.nowIso, summary);
  return { changed: 0, kept: summary.kept, refused: summary.refused, operationId: null };
}

/** Two engines writing the same nights would undo each other every night. */
async function assertNoOtherEngine(ctx: ActorCtx, propertyId: string): Promise<void> {
  const imports = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
  if (imports.enabled && imports.autoApply)
    throw new HttpProblem(
      409,
      "smart_pricing.rate_import",
      "This property already takes prices automatically from a rate import",
      "Set the import to suggest, or switch it off, before smart pricing can run by itself.",
    );
}

/**
 * Give every listing without settings a first set of numbers read from its own prices, in
 * Suggest mode: nothing in the calendar changes until somebody applies it.
 */
export async function setUpSmartPricing(ctx: ActorCtx): Promise<{ ready: number; empty: number }> {
  const plans = (await repo(ctx).plans()).filter((p) => !p.configured);
  let ready = 0;
  for (const plan of plans) {
    const { today } = await clockOf(plan.timezone);
    const learned = await learnSmartPricing(ctx.tx, ctx.orgId, plan, today);
    if (!learned) continue;
    await saveSmartPricing(ctx, plan, { ...fromLearned(learned), mode: "suggest" });
    ready += 1;
  }
  return { ready, empty: plans.length - ready };
}

/** The default rules with this listing's own numbers in them. */
export const fromLearned = (l: LearnedSettings): SmartPricingSettings => ({
  ...DEFAULT_SMART_PRICING,
  baseMinor: l.baseMinor,
  minMinor: l.minMinor,
  maxMinor: l.maxMinor,
  monthBps: l.monthBps,
  weekdayBps: l.weekdayBps,
});

/** Take the rules of one listing to others. Prices, limits and the mode stay each one's own. */
export async function copySmartPricing(
  ctx: ActorCtx,
  fromPlanId: string,
  toPlanIds: readonly string[],
): Promise<{ copied: number }> {
  const plans = await repo(ctx).plans();
  const from = plans.find((p) => p.ratePlanId === fromPlanId);
  if (!from) throw new HttpProblem(404, "not_found", "No such rate plan");
  let copied = 0;
  for (const to of plans.filter((p) => p.ratePlanId !== fromPlanId)) {
    if (!toPlanIds.includes(to.ratePlanId)) continue;
    const { today } = await clockOf(to.timezone);
    const own = to.configured
      ? to.settings
      : await learnSmartPricing(ctx.tx, ctx.orgId, to, today).then((l) =>
          l ? fromLearned(l) : null,
        );
    if (!own) continue;
    await saveSmartPricing(ctx, to, {
      ...from.settings,
      mode: to.configured ? to.settings.mode : "suggest",
      baseMinor: own.baseMinor,
      minMinor: own.minMinor,
      maxMinor: own.maxMinor,
    });
    copied += 1;
  }
  return { copied };
}

/** Everything the studio needs to price in the browser while the manager moves a number. */
export interface StudioData {
  plan: Omit<SmartPricingPlan, "settings" | "lastRun"> & { name: string };
  settings: SmartPricingSettings;
  lastRun: SmartRunSummary | null;
  /** The last run can be put back: its operation is there and nobody has undone it. */
  canUndo: boolean;
  today: string;
  nights: SmartNight[];
  pace: PaceHistory | null;
  paceFrom: SmartProposal["paceFrom"];
  nearby: Array<[string, { sellable: number; booked: number }]>;
  learned: LearnedSettings | null;
  past: PastNight[];
  guardRails: PricingGuardRails;
  /** Another engine writes this property's prices by itself. */
  importRuns: boolean;
  paused: boolean;
  others: Array<{ ratePlanId: string; name: string }>;
}

export async function studioData(ctx: ActorCtx, ratePlanId: string): Promise<StudioData | null> {
  const r = repo(ctx);
  const plans = await r.plans();
  const plan = plans.find((p) => p.ratePlanId === ratePlanId);
  if (!plan) return null;
  const { today } = await clockOf(plan.timezone);
  const day = LocalDate.parse(today);
  const to = day.plusDays(SMART_HORIZON_DAYS - 1).toString();
  const { pace, from: paceFrom } = await usualPace(ctx.tx, ctx.orgId, plan.propertyId, today);
  const imports = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(plan.propertyId);
  const past = await r.past(
    plan,
    day.minusDays(LOOK_BACK_DAYS).toString(),
    day.minusDays(1).toString(),
  );
  const first = past.findIndex((n) => n.booked > 0 || n.askedMinor !== null);
  const [state] = await rawRows<{ paused: boolean | null; op: string | null }>(
    ctx.tx,
    sql`select (settings->>'automation_kill_switch')::boolean as paused,
        (select state from bulk_operation where id::text = ${plan.lastRun?.operationId ?? ""}) as op
      from property where id = ${plan.propertyId}`,
  );
  const { settings, lastRun, ...rest } = plan;
  return {
    plan: { ...rest, name: listingName(plan) },
    settings,
    lastRun,
    canUndo: state?.op === "applied",
    today,
    nights: await r.nights(plan, today, to),
    pace,
    paceFrom,
    nearby: [...(await r.nearby(plan, today, to))].filter(([, n]) => n.sellable > 0),
    learned: await learnSmartPricing(ctx.tx, ctx.orgId, plan, today),
    past: first < 0 ? [] : past.slice(first),
    guardRails: imports.guardRails,
    importRuns: imports.enabled && imports.autoApply,
    paused: state?.paused ?? false,
    others: plans
      .filter((p) => p.ratePlanId !== ratePlanId)
      .map((p) => ({ ratePlanId: p.ratePlanId, name: listingName(p) })),
  };
}

/** The listings, each with its state and what waits to be reviewed. */
export async function smartPricingOverview(
  ctx: ActorCtx,
): Promise<Array<SmartPricingPlan & { name: string }>> {
  return (await repo(ctx).plans()).map((p) => ({ ...p, name: listingName(p) }));
}

export interface SmartSuggestion {
  propertyId: string;
  ratePlanId: string;
  name: string;
  /** Nights whose suggested price waits for a yes. */
  nights: number;
}

/** What the calendar needs: the suggestions waiting, and the rate plans that can explain a price. */
export async function smartSuggestions(
  ctx: ActorCtx,
): Promise<{ smart: SmartSuggestion[]; smartPlanIds: string[] }> {
  const plans = (await repo(ctx).plans()).filter((p) => p.settings.mode !== "off");
  return {
    smartPlanIds: plans.map((p) => p.ratePlanId),
    smart: plans
      .filter((p) => p.settings.mode === "suggest" && (p.lastRun?.changed ?? 0) > 0)
      .map((p) => ({
        propertyId: p.propertyId,
        ratePlanId: p.ratePlanId,
        name: listingName(p),
        nights: p.lastRun!.changed,
      })),
  };
}

export type BulkStep = "apply" | PricingMode;

/**
 * The overview's buttons, over the ticked listings: put the suggestions in the calendar, or
 * change how each one runs. A listing without its numbers yet is left alone and counted.
 */
export async function bulkSmartPricing(
  ctx: ActorCtx,
  ratePlanIds: readonly string[],
  step: BulkStep,
): Promise<{ listings: number; nights: number; skipped: number }> {
  const wanted = new Set(ratePlanIds);
  const plans = (await repo(ctx).plans()).filter((p) => wanted.has(p.ratePlanId));
  const out = { listings: 0, nights: 0, skipped: 0 };
  for (const plan of plans) {
    const imports = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(plan.propertyId);
    const clash = step === "automatic" && imports.enabled && imports.autoApply;
    if (!plan.configured || clash || settingsProblems(plan.settings).length > 0) {
      out.skipped += 1;
      continue;
    }
    const r =
      step === "apply"
        ? await applySmartPricing(ctx, plan)
        : await saveSmartPricing(ctx, plan, { ...plan.settings, mode: step });
    out.listings += 1;
    out.nights += r.changed;
  }
  return out;
}
