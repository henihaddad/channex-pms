import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  GOAL_LEVERS,
  LocalDate,
  PRICING_GOALS,
  PRICING_MODES,
  type PricedNight,
  type SmartPricingSettings,
} from "@pms/core";
import { learnSmartPricing, proposeSmartPrices } from "@pms/jobs";
import { DrizzleSmartPricingRepository, type SmartPricingPlan } from "@pms/db";
import {
  factorText,
  mainReason,
  signedPercent,
  type Say,
} from "../../components/smart-pricing-text";
import { changeLines, lineText, whoText } from "../../components/price-history-text";
import type { ActorCtx } from "../with-permission";
import { container } from "../container";
import { HttpProblem } from "../errors";
import {
  applySmartPricing,
  fromLearned,
  listingName,
  saveSmartPricing,
  smartPlan,
} from "../smart-pricing";
import { nightHistory } from "../price-history";
import { op } from "./op";

/**
 * Smart pricing for the host's assistant (spec 06 §6.5, spec 04 §4.7a): what it would change
 * and why, applying it, and the few settings a host would say out loud. The reasons are the
 * console's own sentences, in English, so the model repeats them instead of inventing some.
 */

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const minor = z.number().int().min(1).max(1_000_000_000);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
/** Listings priced in one call: each one reads its own year of nights. */
const MAX_LISTINGS = 25;

const planInput = {
  propertyId: id.describe("Property id from list_properties"),
  ratePlanId: id
    .optional()
    .describe("Rate plan to use; omit for every base rate plan of the property"),
};

const plansAt = async (ctx: ActorCtx, i: { propertyId: string; ratePlanId?: string }) => {
  if (i.ratePlanId) return [await smartPlan(ctx, i.propertyId, i.ratePlanId)];
  const plans = await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans(i);
  if (plans.length === 0)
    throw new HttpProblem(404, "not_found", "No rate plan in this property", "Check propertyId");
  return plans;
};

/** The rate plan named, or the only one there is. */
async function onePlan(ctx: ActorCtx, i: { propertyId: string; ratePlanId?: string }) {
  const [plan, ...others] = await plansAt(ctx, {
    propertyId: i.propertyId,
    ...(i.ratePlanId ? { ratePlanId: i.ratePlanId } : {}),
  });
  if (others.length > 0)
    throw new HttpProblem(
      422,
      "rate_plan_needed",
      "This property has several rate plans",
      `Pass one ratePlanId: ${[plan!, ...others].map((p) => `${p.ratePlanId} (${listingName(p)})`).join(", ")}`,
    );
  return plan!;
}

async function now(plan: SmartPricingPlan): Promise<{ nowIso: string; today: string }> {
  const { clock } = await container();
  return { nowIso: clock.now().toString(), today: clock.today(plan.timezone).toString() };
}

const words = async (): Promise<Say> =>
  (await getTranslations({ locale: "en", namespace: "smartPricing" })) as unknown as Say;

/** "Last minute −20% (3 days to go)" */
function sentence(n: PricedNight, t: Say, currency: string): string {
  const f = mainReason(n.factors);
  if (!f) return t("changes.base");
  const { label, hint } = factorText(f, t, currency, "en");
  return `${label}${f.bps === 0 ? "" : ` ${signedPercent(f.bps, "en")}`}${hint ? ` (${hint})` : ""}`;
}

const listing = (p: SmartPricingPlan) => ({
  propertyId: p.propertyId,
  ratePlanId: p.ratePlanId,
  listing: listingName(p),
  currency: p.currency,
  mode: p.settings.mode,
});

export const listPriceSuggestions = op({
  name: "list_price_suggestions",
  title: "List smart price suggestions",
  description:
    "List the nights whose price smart pricing would change, per listing: the price now, the smart price, a shorter or longer minimum stay when it suggests one, and the main reason. Nothing has been changed: apply_price_suggestions writes them and explain_price shows the whole sum behind one night. Listings in automatic mode are already up to date, and listings in mode off have no suggestions; set_smart_pricing changes the mode.",
  permission: "yield_rule:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("Only this property"),
    days: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(60)
      .describe("How many days ahead to look, 1 to 365 (default 60)"),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .default(30)
      .describe("How many nights to list per listing, soonest first (default 30)"),
  }),
  rest: { method: "GET", path: "/api/v1/pricing/suggestions" },
  run: async (ctx, i) => {
    const plans = await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans(
      i.propertyId ? { propertyId: i.propertyId } : {},
    );
    // the count of the last run only decides who comes first: a price may have changed since
    const waiting = plans
      .filter((p) => p.settings.mode === "suggest")
      .sort((a, b) => (b.lastRun?.changed ?? 0) - (a.lastRun?.changed ?? 0));
    const t = await words();
    const listings = [];
    for (const p of waiting.slice(0, MAX_LISTINGS)) {
      const proposal = await proposeSmartPrices(ctx.tx, ctx.orgId, p, {
        ...(await now(p)),
        days: i.days,
      });
      const { changes } = proposal.result;
      if (changes.length === 0) continue;
      const priced = new Map(proposal.nights.map((n) => [n.date, n]));
      const states = new Map(proposal.states.map((s) => [s.date, s]));
      listings.push({
        ...listing(p),
        nightsToChange: changes.length,
        nights: changes.slice(0, i.limit).map((c) => {
          const n = priced.get(c.date)!;
          return {
            night: c.date,
            priceNowMinor: states.get(c.date)?.rateMinor ?? null,
            smartPriceMinor: n.priceMinor,
            ...(n.minStay === null
              ? {}
              : { minStayNow: states.get(c.date)?.minStay ?? 1, minStay: n.minStay }),
            reason: sentence(n, t, p.currency),
          };
        }),
      });
    }
    const count = (mode: SmartPricingSettings["mode"]) =>
      plans.filter((p) => p.settings.mode === mode).length;
    return {
      listings,
      moreListings: Math.max(0, waiting.length - MAX_LISTINGS),
      modes: { automatic: count("automatic"), suggest: count("suggest"), off: count("off") },
    };
  },
});

export const explainPrice = op({
  name: "explain_price",
  title: "Explain a night's price",
  description:
    "Show the whole sum behind the smart price of one night: the base price, then the month, weekday, event, demand, lead time or gap that raised or lowered it, each with its amount. The amounts add up to smartPriceMinor exactly. Discounts that were considered but not taken are listed with used false. Use it when the host asks why a night costs what it does.",
  permission: "yield_rule:read",
  scope: "property",
  write: false,
  audit: false,
  resolveScope: byProperty,
  schema: z.object({
    propertyId: planInput.propertyId,
    ratePlanId: id
      .optional()
      .describe("Rate plan to explain; needed only when the property has more than one"),
    night: day.describe("The night, YYYY-MM-DD, within the next 365 days"),
  }),
  rest: { method: "GET", path: "/api/v1/pricing/explain" },
  run: async (ctx, i) => {
    const p = await onePlan(ctx, i);
    if (p.settings.baseMinor === null)
      throw new HttpProblem(
        422,
        "smart_pricing.base_missing",
        "Smart pricing is not set up for this listing",
        "Call set_smart_pricing with mode suggest: it starts from the listing's own prices.",
      );
    const at = await now(p);
    const days = LocalDate.parse(at.today).daysUntil(LocalDate.parse(i.night)) + 1;
    const { nights, states, result } =
      days < 1 || days > 365
        ? { nights: [], states: [], result: null }
        : await proposeSmartPrices(ctx.tx, ctx.orgId, p, { ...at, days });
    const n = nights.at(-1);
    if (!n || n.date !== i.night)
      throw new HttpProblem(
        422,
        "night_out_of_range",
        "That night is not in the calendar",
        `Ask for a night from ${at.today} on, at most a year ahead.`,
      );
    const t = await words();
    const state = states.at(-1)!;
    return {
      ...listing(p),
      night: n.date,
      status: n.status,
      priceNowMinor: state.rateMinor ?? null,
      smartPriceMinor: n.priceMinor,
      keptAtHandTypedPrice: result?.kept.includes(n.date) ?? false,
      minStayNow: state.minStay ?? 1,
      suggestedMinStay: n.minStay,
      sum: n.factors.map((f) => {
        const { label, hint } = factorText(f, t, p.currency, "en");
        return {
          step: label,
          ...(hint ? { detail: hint } : {}),
          percent: f.bps / 100,
          amountMinor: f.amountMinor,
          used: !f.skipped,
        };
      }),
    };
  },
});

export const getPriceHistory = op({
  name: "get_price_history",
  title: "Price history of a night",
  description:
    "Show who or what changed one night, and when: its price, minimum and maximum stay and closures, each as it was and as it became. The last change is first; a change can come from a person, an assistant, smart pricing, a price import, an undo, or the rate plan this one follows. Use it when the host asks why a price moved or who changed it. To put an old price back, pass priceBeforeMinor to set_prices. Changes are kept for thirteen months.",
  permission: "ari:read",
  scope: "property",
  write: false,
  audit: false,
  resolveScope: byProperty,
  schema: z.object({
    propertyId: planInput.propertyId,
    ratePlanId: id
      .optional()
      .describe("Rate plan to look at; needed only when the property has more than one"),
    night: day.describe("The night, YYYY-MM-DD"),
  }),
  rest: { method: "GET", path: "/api/v1/ari/history" },
  run: async (ctx, i) => {
    const ratePlanId = i.ratePlanId ?? (await onePlan(ctx, i)).ratePlanId;
    const h = await nightHistory(ctx, { ...i, ratePlanId });
    const t = (await getTranslations({
      locale: "en",
      namespace: "priceHistory",
    })) as unknown as Say;
    return {
      propertyId: h.propertyId,
      ratePlanId,
      listing: h.listing,
      ratePlan: h.plan,
      followsRatePlan: h.follows,
      night: h.night,
      currency: h.currency,
      priceNowMinor: h.now?.values.rate ?? null,
      lastSetAt: h.now?.at ?? null,
      changes: h.changes.map((c) => ({
        at: c.at,
        who: whoText(c, h.follows, t),
        changed: changeLines(c.change, t, h.currency, "en").map((l) => lineText(l, t)),
        ...(c.change.rate
          ? { priceBeforeMinor: c.change.rate[0], priceAfterMinor: c.change.rate[1] }
          : {}),
        ...(c.nightCount > 1
          ? {
              partOfAChangeOf: {
                nights: c.nightCount,
                firstNight: c.firstNight,
                lastNight: c.lastNight,
              },
            }
          : {}),
      })),
      olderChangesExist: h.more,
    };
  },
});

export const applyPriceSuggestions = op({
  name: "apply_price_suggestions",
  title: "Apply smart prices",
  description:
    "Write the smart prices of a property into its calendar and send them to every connected channel. Omit nights for every suggested night in the next year, or pass the nights the host picked from list_price_suggestions. Prices the host typed by hand since automatic pricing took over are kept, and the property's own price limits are never crossed. Each listing's undoId puts its nights back.",
  permission: "ari:bulk_execute",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...planInput,
    nights: z
      .array(day)
      .min(1)
      .max(365)
      .optional()
      .describe("Only these nights, YYYY-MM-DD; omit for every suggested night"),
  }),
  rest: { method: "POST", path: "/api/v1/pricing/suggestions/apply" },
  run: async (ctx, i) => {
    const plans = (
      await plansAt(ctx, {
        propertyId: i.propertyId,
        ...(i.ratePlanId ? { ratePlanId: i.ratePlanId } : {}),
      })
    ).filter((p) => i.ratePlanId !== undefined || p.settings.mode !== "off");
    if (plans.length === 0)
      throw new HttpProblem(
        409,
        "smart_pricing.off",
        "Smart pricing is off for this property",
        "Call set_smart_pricing with mode suggest first.",
      );
    const listings = [];
    for (const p of plans) {
      const r = await applySmartPricing(ctx, p, i.nights ? { dates: i.nights } : {});
      listings.push({
        ...listing(p),
        nightsChanged: r.changed,
        nightsKeptAtHandTypedPrice: r.kept,
        nightsHeldByPriceLimits: r.refused,
        undoId: r.operationId,
      });
    }
    return {
      listings,
      note: "Saved locally and queued for every connected channel; get_sync_health shows delivery.",
    };
  },
});

export const setSmartPricing = op({
  name: "set_smart_pricing",
  title: "Set up smart pricing",
  description:
    "Turn smart pricing on, off or to suggestions for a property, and set its base, minimum and maximum price or its goal. A listing without settings starts from numbers read from its own bookings and calendar. In automatic mode the prices are written at once, every night, and after every booking; in suggest mode nothing changes until apply_price_suggestions. Only change the mode or a limit when the host asked for it.",
  permission: "yield_rule:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    ...planInput,
    mode: z
      .enum(PRICING_MODES)
      .optional()
      .describe("off, suggest (the host approves) or automatic (prices update by themselves)"),
    baseMinor: minor.optional().describe("Base price of a normal weeknight, minor units"),
    minMinor: minor.optional().describe("Never price below this, minor units"),
    maxMinor: minor.optional().describe("Never price above this, minor units"),
    goal: z
      .enum(PRICING_GOALS)
      .optional()
      .describe("fill (more nights sold), balanced, or rate (hold the price)"),
  }),
  rest: { method: "PUT", path: "/api/v1/pricing/smart" },
  run: async (ctx, i) => {
    const plans = await plansAt(ctx, {
      propertyId: i.propertyId,
      ...(i.ratePlanId ? { ratePlanId: i.ratePlanId } : {}),
    });
    const listings = [];
    for (const p of plans) {
      let settings = p.settings;
      if (!p.configured) {
        const learned = await learnSmartPricing(ctx.tx, ctx.orgId, p, (await now(p)).today);
        settings = { ...(learned ? fromLearned(learned) : settings), mode: "suggest" };
      }
      const r = await saveSmartPricing(ctx, p, {
        ...settings,
        ...(i.goal ? GOAL_LEVERS[i.goal] : {}),
        ...(i.mode ? { mode: i.mode } : {}),
        ...(i.baseMinor ? { baseMinor: i.baseMinor } : {}),
        ...(i.minMinor ? { minMinor: i.minMinor } : {}),
        ...(i.maxMinor ? { maxMinor: i.maxMinor } : {}),
      });
      const saved = await smartPlan(ctx, p.propertyId, p.ratePlanId);
      const { baseMinor, minMinor, maxMinor } = saved.settings;
      listings.push({
        ...listing(saved),
        baseMinor,
        minMinor,
        maxMinor,
        nightsChanged: r.changed,
        nightsToReview: saved.settings.mode === "suggest" ? (saved.lastRun?.changed ?? 0) : 0,
        undoId: r.operationId,
      });
    }
    return { listings };
  },
});
