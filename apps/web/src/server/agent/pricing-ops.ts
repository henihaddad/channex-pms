import { z } from "zod";
import {
  parseSmartPricing,
  PRICING_STRATEGIES,
  PRICING_MODES,
  type CellChange,
  type PriceStep,
  type SettingsProblem,
} from "@pms/core";
import { DrizzleSmartPricingRepository, type SmartPlanRow } from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { HttpProblem } from "../errors";
import { nightDetails } from "../night";
import { putPricesBack } from "../price-history";
import { applyTips, savePricing } from "../smart-pricing";
import { byProperty, day, id, op } from "./op";
import { given } from "@/api/given";

/**
 * Prices for the host's assistant (spec 04 §4.7a, spec 06 §6.5c): what waits for a yes and why, one
 * night's price explained and put back, the yes itself, and the settings. The same code, limits and
 * undo as the console's own buttons.
 */

const minor = given(z.number().int().min(1).max(100_000_000));

/** "weekday: 10000 → 11200, Friday": a reason as the model reads it, with the money it moved. */
const reasons = (steps: readonly PriceStep[]) =>
  steps.map((s) => ({
    reason: s.factor,
    fromMinor: s.fromMinor,
    toMinor: s.toMinor,
    ...s.params,
  }));

/** "rate: 12000 → 13000": what moved on a night. */
const moved = (change: CellChange) =>
  Object.entries(change).map(([what, [from, to]]) => ({ what, from, to }));

const plansOf = (ctx: ActorCtx, f: { propertyId?: string; ratePlanId?: string }) =>
  new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans(f);

async function planIn(
  ctx: ActorCtx,
  propertyId: string,
  ratePlanId: string,
): Promise<SmartPlanRow> {
  const [plan] = await plansOf(ctx, { ratePlanId });
  if (!plan || plan.propertyId !== propertyId)
    throw new HttpProblem(
      404,
      "not_found",
      "No such base rate plan in this property",
      "Use the ids from list_properties; derived rate plans follow their parent",
    );
  return plan;
}

export const getPriceSuggestions = op({
  name: "get_price_suggestions",
  title: "Smart price suggestions",
  description:
    "What smart pricing would change: for each night, the price now, the price it suggests and every reason with the money it moves (season, weekday, holiday, pace, rooms left, last minute, a gap between two stays, the host's own limits). Also says where smart pricing is off, suggesting or on autopilot. Nothing changes until apply_price_suggestions.",
  permission: "yield_rule:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("One property; omit for all"),
    firstNight: day.optional().describe("Default: today"),
    lastNight: day.optional(),
    limit: given(z.number().int().min(1).max(200)).default(60),
  }),
  rest: { method: "GET", path: "/api/v1/pricing/suggestions" },
  run: async (ctx, i) => {
    const { clock } = await container();
    const nowIso = clock.now().toString();
    const repo = new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId);
    const plans = await plansOf(ctx, i.propertyId ? { propertyId: i.propertyId } : {});
    const totals = await repo.totals(nowIso);
    const nights = await repo.suggestions({
      ratePlanIds: plans.map((p) => p.ratePlanId),
      nowIso,
      ...(i.firstNight ? { from: i.firstNight } : {}),
      ...(i.lastNight ? { to: i.lastNight } : {}),
      states: ["open"],
      limit: i.limit,
    });
    const currency = new Map(plans.map((p) => [p.ratePlanId, p.currency]));
    return {
      places: plans.map((p) => ({
        propertyId: p.propertyId,
        property: p.propertyTitle,
        roomType: p.roomTypeTitle,
        ratePlanId: p.ratePlanId,
        mode: p.settings.mode,
        strategy: p.settings.strategy,
        minMinor: p.settings.minMinor,
        maxMinor: p.settings.maxMinor,
        currency: p.currency,
        nightsWaiting: totals.get(p.ratePlanId)?.open ?? 0,
      })),
      nights: nights.map((n) => ({
        propertyId: n.propertyId,
        ratePlanId: n.ratePlanId,
        date: n.date,
        currency: currency.get(n.ratePlanId),
        nowMinor: n.currentMinor,
        suggestedMinor: n.priceMinor,
        ...(n.minStay !== null ? { minStay: n.minStay } : {}),
        reasons: reasons(n.steps),
      })),
      more: nights.length === i.limit,
    };
  },
});

export const explainPrice = op({
  name: "explain_price",
  title: "Explain one night's price",
  description:
    "Why a night costs what it costs: its price now, every change of its price and stay rules in the last 13 months (newest first: who or what made it, when, from what to what, and how many other nights the same change moved), and what smart pricing thinks of it, reason by reason. Use it when the host asks why a price is high or low, or who changed it. Prices are in minor units; a longest stay of 0 is none. A change with canPutBack can be taken back with put_prices_back.",
  permission: "ari:read",
  scope: "property",
  write: false,
  audit: false,
  resolveScope: byProperty,
  schema: z.object({
    propertyId: id,
    ratePlanId: id.describe("Rate plan id from list_properties"),
    date: day.describe("The night, YYYY-MM-DD"),
  }),
  rest: { method: "GET", path: "/api/v1/pricing/explain" },
  run: async (ctx, i) => {
    const n = await nightDetails(ctx, i.ratePlanId, i.date);
    if (n.propertyId !== i.propertyId)
      throw new HttpProblem(404, "not_found", "Rate plan not in this property");
    return {
      date: n.date,
      currency: n.currency,
      priceMinor: n.values.rate ?? null,
      minStay: n.values.minStay ?? null,
      closed: n.values.stopSell ?? false,
      follows: n.follows,
      version: n.version,
      lastWritten: n.last && { how: n.last.source, by: n.last.by?.name ?? null, at: n.last.at },
      history: n.history.map((h) => ({
        changeId: h.id,
        at: h.at,
        how: h.source,
        by: h.by?.name ?? null,
        changes: moved(h.change),
        nights: h.nightCount,
        firstNight: h.firstNight,
        lastNight: h.lastNight,
        canPutBack: h.canPutBack,
        otherNightsToPutBack: h.others,
      })),
      smart: n.smart
        ? {
            state: n.smart.state,
            suggestedMinor: n.smart.priceMinor,
            stoppedBy: n.smart.rail,
            reasons: reasons(n.smart.steps),
          }
        : null,
    };
  },
});

export const putPricesBackOp = op({
  name: "put_prices_back",
  title: "Put a change of prices back",
  description:
    "Take back one change that explain_price lists, of prices or of stay rules. With `night` that night goes back to what it was before the change, whatever has been done to it since. Without it the whole change goes back, except nights that somebody has changed since and nights that are over. First call it without confirm: nothing changes, and the answer lists the nights with what they would become. After the host agrees, call it again with confirm true: every connected channel follows at once. A price put back counts as set by hand, so smart pricing leaves that night alone. A rate that follows another cannot be put back: do it on the one it follows. Returns an undo id.",
  permission: "ari:update_rate",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    changeId: id.describe("From explain_price"),
    night: day.optional().describe("Only this night of the change"),
    version: given(z.number().int().min(0))
      .optional()
      .describe("With night: the version explain_price gave, to refuse if it has changed since"),
    confirm: z.boolean().default(false).describe("false: only say what changes. true: do it"),
  }),
  looks: (i) => !i.confirm,
  rest: { method: "POST", path: "/api/v1/pricing/put-back" },
  run: async (ctx, i) => {
    const r = await putPricesBack(ctx, i, i.confirm);
    return {
      applied: r.undoId !== null,
      propertyId: i.propertyId,
      ratePlanId: r.ratePlanId,
      nights: r.nights.map((n) => ({ date: n.date, changes: moved(n.change) })),
      changedSince: r.kept,
      over: r.over,
      undoId: r.undoId,
    };
  },
});

export const applyPriceSuggestions = op({
  name: "apply_price_suggestions",
  title: "Use smart price suggestions",
  description:
    "Put suggested prices on the calendar and send them to every channel: all waiting nights of a property, a range, or named dates. Only what get_price_suggestions shows as waiting changes; a night whose price has moved since is left alone. Returns an undo id.",
  permission: "ari:update_rate",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    ratePlanIds: z.array(id).max(50).optional().describe("Omit for every rate plan"),
    firstNight: day.optional(),
    lastNight: day.optional(),
    dates: z.array(day).max(400).optional().describe("Only these nights"),
  }),
  rest: { method: "POST", path: "/api/v1/pricing/apply" },
  run: async (ctx, i) => {
    const r = await applyTips(ctx, {
      propertyIds: [i.propertyId],
      ...(i.ratePlanIds ? { ratePlanIds: i.ratePlanIds } : {}),
      ...(i.firstNight ? { from: i.firstNight } : {}),
      ...(i.lastNight ? { to: i.lastNight } : {}),
      ...(i.dates ? { dates: i.dates } : {}),
    });
    return { nightsChanged: r.nights, undoIds: r.undo.map((u) => u.id) };
  },
});

const PROBLEMS: Record<SettingsProblem, string> = {
  min_above_max: "The lowest price is above the highest",
  base_below_min: "The average night is below the lowest price",
  base_above_max: "The average night is above the highest price",
  autopilot_needs_min: "Autopilot needs a lowest price (minMinor); ask the host for one",
  outside_engine: "Another pricing engine already applies its prices to this property by itself",
};

export const setSmartPricing = op({
  name: "set_smart_pricing",
  title: "Set up smart pricing",
  description:
    "Turn smart pricing off, on for suggestions, or on autopilot for one rate plan, and set the lowest and highest price, the price of an average night and the strategy (fill, balanced, earn). Left-out fields keep their value. Autopilot changes prices by itself within the limits and needs a lowest price; confirm it with the host.",
  permission: "yield_rule:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    ratePlanId: id,
    mode: z.enum(PRICING_MODES).optional(),
    strategy: z.enum(PRICING_STRATEGIES).optional(),
    baseMinor: minor.nullable().optional().describe("Price of an average night; null to learn it"),
    minMinor: minor.nullable().optional().describe("Never below this; null for no limit"),
    maxMinor: minor.nullable().optional().describe("Never above this; null for no limit"),
  }),
  rest: { method: "PUT", path: "/api/v1/pricing/settings" },
  run: async (ctx, i) => {
    const plan = await planIn(ctx, i.propertyId, i.ratePlanId);
    const { mode, strategy, baseMinor, minMinor, maxMinor } = i;
    const given = Object.fromEntries(
      Object.entries({ mode, strategy, baseMinor, minMinor, maxMinor }).filter(
        ([, v]) => v !== undefined,
      ),
    );
    const next = parseSmartPricing({ ...plan.settings, ...given });
    const r = await savePricing(ctx, i.ratePlanId, next);
    if (r.problems.length > 0)
      throw new HttpProblem(
        422,
        "pricing_settings",
        "These settings do not fit together",
        r.problems.map((p) => PROBLEMS[p]).join("; "),
      );
    return {
      ratePlanId: i.ratePlanId,
      mode: next.mode,
      strategy: next.strategy,
      minMinor: next.minMinor,
      maxMinor: next.maxMinor,
      nightsChanged: r.applied,
      nightsWaiting: r.suggested,
    };
  },
});

export const PRICING_OPS = [
  getPriceSuggestions,
  explainPrice,
  putPricesBackOp,
  applyPriceSuggestions,
  setSmartPricing,
] as const;
