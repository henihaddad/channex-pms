import {
  parseSmartPricing,
  publicHolidays,
  smartPricingProblems,
  type SettingsProblem,
  type SmartPlan,
  type SmartPricingSettings,
} from "@pms/core";
import { DrizzleSmartPricingRepository, type SmartPlanRow, type SmartPlanTotals } from "@pms/db";
import {
  acceptSuggestions,
  computePlan,
  pricingContext,
  refreshPlans,
  replayPlan,
  smartEarnings,
  stopSmartPricing,
  type AcceptedPrices,
} from "@pms/jobs";
import { container } from "./container";
import { HttpProblem, notFound } from "./errors";
import type { ActorCtx } from "./with-permission";
import type {
  PlaceView,
  PreviewNight,
  PricingDetail,
  PricingPreview,
  ReplayView,
} from "@/components/smart-pricing/types";

/** Smart pricing for the console (spec 06 §6.5c): what the pages show and the buttons do. */

const repoOf = (ctx: ActorCtx) => new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId);

/** "Bica Flat", or "Casa do Fado · Double room" where one place sells several. */
const placeName = (p: SmartPlanRow): string =>
  p.plansOfProperty === 1 ? p.propertyTitle : `${p.propertyTitle} · ${p.roomTypeTitle}`;

function placeView(
  p: SmartPlanRow,
  totals: SmartPlanTotals | undefined,
  earned: { netMinor: number; nights: number } | undefined,
): PlaceView {
  return {
    ratePlanId: p.ratePlanId,
    propertyId: p.propertyId,
    name: placeName(p),
    city: p.city,
    photoUrl: p.photoUrl,
    currency: p.currency,
    units: p.units,
    settings: p.settings,
    enabledAt: p.enabledAt,
    lastRunAt: p.lastRunAt,
    lastError: p.lastError,
    totals: totals ?? null,
    earned: earned ? { netMinor: earned.netMinor, nights: earned.nights } : null,
  };
}

/** Every place with its mode, what waits for a yes, and what it has earned. */
export async function pricingOverview(ctx: ActorCtx): Promise<PlaceView[]> {
  const repo = repoOf(ctx);
  const plans = await repo.plans();
  const { clock } = await container();
  const totals = await repo.totals(clock.today("UTC").toString());
  const earned = await smartEarnings(ctx.tx, ctx.orgId);
  return plans.map((p) => placeView(p, totals.get(p.ratePlanId), earned.get(p.ratePlanId)));
}

async function planOf(ctx: ActorCtx, ratePlanId: string): Promise<SmartPlanRow> {
  const [plan] = await repoOf(ctx).plans({ ratePlanId });
  if (!plan) throw notFound();
  return plan;
}

/** Off has no preview of its own: show what suggestions would look like. */
const asPreview = (s: SmartPricingSettings): SmartPricingSettings =>
  s.mode === "off" ? { ...s, mode: "suggest" } : s;

const nightsOf = (p: SmartPlan): PreviewNight[] =>
  p.nights.map((n) => ({
    d: n.date,
    s: n.state,
    c: n.currentMinor,
    p: n.priceMinor,
    m: n.minStay,
    r: n.rail,
    w: n.steps,
  }));

/** The page of one place: settings, the months ahead with a reason for every price, the replay. */
export async function pricingDetail(ctx: ActorCtx, ratePlanId: string): Promise<PricingDetail> {
  const plan = await planOf(ctx, ratePlanId);
  const repo = repoOf(ctx);
  const clock = (await container()).clock;
  const today = clock.today(plan.timezone).toString();
  const nowIso = clock.now().toString();
  const history = await pricingContext(ctx.tx, ctx.orgId, today);
  const settings = asPreview(plan.settings);
  const at = { today, nowIso };
  const done = await computePlan(ctx.tx, ctx.orgId, history, plan, settings, at);
  const replayed = await replayPlan(ctx.tx, ctx.orgId, history, plan, settings, today);
  const totals = await repo.totals(today);
  const earned = await smartEarnings(ctx.tx, ctx.orgId, [ratePlanId]);
  const last = done?.plan.nights.at(-1)?.date ?? today;
  return {
    place: placeView(plan, totals.get(ratePlanId), earned.get(ratePlanId)),
    today,
    preview: done ? previewOf(done) : null,
    replay: replayed ? replayView(replayed) : null,
    holidays: publicHolidays(plan.country, today, last).map((h) => ({ d: h.date, code: h.code })),
    others: history.plans
      .filter((p) => p.ratePlanId !== ratePlanId)
      .map((p) => ({ ratePlanId: p.ratePlanId, name: placeName(p), currency: p.currency })),
  };
}

const previewOf = (done: NonNullable<Awaited<ReturnType<typeof computePlan>>>): PricingPreview => ({
  baseMinor: done.plan.baseMinor,
  baseFrom: done.plan.baseFrom,
  basis: done.model.basis,
  ownNights: done.model.ownNights,
  summary: done.plan.summary,
  nights: nightsOf(done.plan),
});

const replayView = (r: NonNullable<Awaited<ReturnType<typeof replayPlan>>>): ReplayView => ({
  from: r.from,
  soldNights: r.soldNights,
  emptyNights: r.emptyNights,
  higher: r.higher,
  lower: r.lower,
  same: r.same,
  paidMinor: r.paidMinor,
  carefulMinor: r.carefulMinor,
  hopefulMinor: r.hopefulMinor,
  examples: r.examples.map((e) => ({
    d: e.date,
    paid: e.paidMinor,
    p: e.priceMinor,
    w: e.steps,
  })),
});

/** The same months with settings nobody has saved yet. Reads only. */
export async function previewPricing(
  ctx: ActorCtx,
  ratePlanId: string,
  raw: unknown,
): Promise<{ preview: PricingPreview | null; replay: ReplayView | null }> {
  const plan = await planOf(ctx, ratePlanId);
  const clock = (await container()).clock;
  const today = clock.today(plan.timezone).toString();
  const history = await pricingContext(ctx.tx, ctx.orgId, today);
  const settings = asPreview(parseSmartPricing(raw));
  const at = { today, nowIso: clock.now().toString() };
  const done = await computePlan(ctx.tx, ctx.orgId, history, plan, settings, at);
  const replayed = await replayPlan(ctx.tx, ctx.orgId, history, plan, settings, today);
  return {
    preview: done ? previewOf(done) : null,
    replay: replayed ? replayView(replayed) : null,
  };
}

/** Save and price again in one step, so what the host sees next is what they chose. */
export async function savePricing(
  ctx: ActorCtx,
  ratePlanId: string,
  raw: unknown,
): Promise<{ problems: SettingsProblem[]; applied: number; suggested: number }> {
  const plan = await planOf(ctx, ratePlanId);
  const next = parseSmartPricing(raw);
  const problems = smartPricingProblems(next);
  if (next.mode === "autopilot" && (await repoOf(ctx).outsideDriver(plan.propertyId)) !== null)
    problems.push("outside_engine");
  if (problems.length > 0) return { problems, applied: 0, suggested: 0 };
  const { clock } = await container();
  await repoOf(ctx).save(plan, next, ctx.userId, clock.now().toString());
  if (next.mode === "off") {
    await repoOf(ctx).forget(ratePlanId, clock.today(plan.timezone).toString());
    return { problems: [], applied: 0, suggested: 0 };
  }
  const [run] = await refreshPlans(ctx.tx, ctx.orgId, clock, {
    ratePlanId,
    propertyId: plan.propertyId,
  });
  return { problems: [], applied: run?.applied ?? 0, suggested: run?.suggested ?? 0 };
}

/** Price a property again because something the host decides there changed (a season). */
export async function repriceProperty(ctx: ActorCtx, propertyId: string): Promise<void> {
  await refreshPlans(ctx.tx, ctx.orgId, (await container()).clock, { propertyId });
}

/** Turn suggestions on for many places at once; ones already on keep their own settings. */
export async function suggestFor(
  ctx: ActorCtx,
  ratePlanIds: readonly string[],
): Promise<{ places: number; suggested: number }> {
  const repo = repoOf(ctx);
  const { clock } = await container();
  const wanted = new Set(ratePlanIds);
  const plans = (await repo.plans()).filter(
    (p) => wanted.has(p.ratePlanId) && p.settings.mode === "off",
  );
  for (const p of plans)
    await repo.save(p, { ...p.settings, mode: "suggest" }, ctx.userId, clock.now().toString());
  const on = new Set(plans.map((p) => p.ratePlanId));
  const runs = await refreshPlans(ctx.tx, ctx.orgId, clock);
  return {
    places: plans.length,
    suggested: runs.filter((r) => on.has(r.ratePlanId)).reduce((a, r) => a + r.suggested, 0),
  };
}

/**
 * The same way of pricing on other places: strategy, reasons, daily limit and hold. Never the
 * amounts: a floor of €90 for a studio is no floor for a villa.
 */
export async function copyPricing(
  ctx: ActorCtx,
  fromPlanId: string,
  toPlanIds: readonly string[],
): Promise<number> {
  const from = await planOf(ctx, fromPlanId);
  const repo = repoOf(ctx);
  const { clock } = await container();
  const { strategy, maxStepBps, holdHours, factors, windowDays, mode } = from.settings;
  const wanted = new Set(toPlanIds);
  const targets = (await repo.plans()).filter(
    (p) => wanted.has(p.ratePlanId) && p.ratePlanId !== fromPlanId,
  );
  for (const p of targets)
    await repo.save(
      p,
      {
        ...p.settings,
        strategy,
        maxStepBps,
        holdHours,
        factors,
        windowDays,
        // autopilot needs a floor of its own; without one the place starts with suggestions
        mode: mode === "autopilot" && p.settings.minMinor === null ? "suggest" : mode,
      },
      ctx.userId,
      clock.now().toString(),
    );
  if (mode !== "off") await refreshPlans(ctx.tx, ctx.orgId, clock);
  return targets.length;
}

export async function applyTips(
  ctx: ActorCtx,
  q: {
    ratePlanIds?: string[];
    propertyIds?: string[];
    dates?: string[];
    from?: string;
    to?: string;
  },
): Promise<AcceptedPrices> {
  const { clock } = await container();
  const today = clock.today("UTC").toString();
  return acceptSuggestions(
    ctx.tx,
    ctx.orgId,
    clock,
    {
      from: q.from && q.from > today ? q.from : today,
      ...(q.to ? { to: q.to } : {}),
      ...(q.ratePlanIds ? { ratePlanIds: q.ratePlanIds } : {}),
      ...(q.propertyIds ? { propertyIds: q.propertyIds } : {}),
      ...(q.dates ? { dates: q.dates } : {}),
    },
    ctx.userId,
  );
}

/** "Not this one": quiet until the engine says something clearly different. */
export async function dismissTips(
  ctx: ActorCtx,
  ratePlanId: string,
  dates: readonly string[],
): Promise<number> {
  return repoOf(ctx).dismiss(ratePlanId, dates);
}

/** Give nights priced by hand back to smart pricing, and price them right away. */
export async function releaseNights(
  ctx: ActorCtx,
  ratePlanId: string,
  dates: readonly string[],
): Promise<void> {
  const plan = await planOf(ctx, ratePlanId);
  await repoOf(ctx).release(ratePlanId, dates);
  await refreshPlans(ctx.tx, ctx.orgId, (await container()).clock, {
    ratePlanId,
    propertyId: plan.propertyId,
  });
}

export async function stopPricing(
  ctx: ActorCtx,
  q: { ratePlanId?: string; propertyId?: string; restore: boolean },
): Promise<{ plans: number; restored: number }> {
  if (!q.ratePlanId && !q.propertyId)
    throw new HttpProblem(400, "bad_request", "Say which place to stop");
  return stopSmartPricing(ctx.tx, ctx.orgId, (await container()).clock, q, ctx.userId);
}
