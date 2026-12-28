"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { SettingsProblem } from "@pms/core";
import type { AcceptedPrices } from "@pms/jobs";
import type {
  PlaceView,
  PricingDetail,
  PricingPreview,
  ReplayView,
} from "@/components/smart-pricing/types";
import {
  applyTips,
  copyPricing,
  dismissTips,
  previewPricing,
  pricingDetail,
  pricingOverview,
  releaseNights,
  savePricing,
  stopPricing,
  suggestFor,
} from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";

/**
 * Smart pricing (spec 06 §6.5c), for the revenue manager and the owner-operator (spec 02):
 * reading needs the pricing-rules permission, changing how prices are made needs the right to
 * change rules, and putting prices on the calendar the right to change prices.
 */
const id = z.string().uuid();
const ids = z.array(id).min(1).max(500);
const night = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const nights = z.array(night).min(1).max(730);
const refresh = () => {
  revalidatePath("/calendar/pricing", "layout");
  revalidatePath("/calendar");
};

export const loadPricingOverview = withPermission<[], PlaceView[]>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  async (ctx) => pricingOverview(ctx),
);

export const loadPricingDetail = withPermission<[string], PricingDetail>(
  "yield_rule:read",
  { scope: "organization", schema: id, audit: false },
  async (ctx, ratePlanId) => pricingDetail(ctx, ratePlanId),
);

const settingsInput = z.object({ ratePlanId: id, settings: z.record(z.string(), z.unknown()) });
type SettingsInput = z.infer<typeof settingsInput>;

export const previewPricingAction = withPermission<
  [SettingsInput],
  { preview: PricingPreview | null; replay: ReplayView | null }
>(
  "yield_rule:read",
  { scope: "organization", schema: settingsInput, audit: false },
  async (ctx, i) => previewPricing(ctx, i.ratePlanId, i.settings),
);

export const savePricingAction = withPermission<
  [SettingsInput],
  { problems: SettingsProblem[]; applied: number; suggested: number }
>("yield_rule:update", { scope: "organization", schema: settingsInput }, async (ctx, i) => {
  const r = await savePricing(ctx, i.ratePlanId, i.settings);
  refresh();
  return r;
});

export const suggestForAction = withPermission<[string[]], { places: number; suggested: number }>(
  "yield_rule:update",
  { scope: "organization", schema: ids },
  async (ctx, ratePlanIds) => {
    const r = await suggestFor(ctx, ratePlanIds);
    refresh();
    return r;
  },
);

const copyInput = z.object({ from: id, to: ids });
export const copyPricingAction = withPermission<[z.infer<typeof copyInput>], number>(
  "yield_rule:update",
  { scope: "organization", schema: copyInput },
  async (ctx, i) => {
    const n = await copyPricing(ctx, i.from, i.to);
    refresh();
    return n;
  },
);

const applyInput = z.object({
  ratePlanIds: ids.optional(),
  propertyIds: ids.optional(),
  dates: nights.optional(),
  from: night.optional(),
  to: night.optional(),
});
export const applyTipsAction = withPermission<[z.infer<typeof applyInput>], AcceptedPrices>(
  "ari:update_rate",
  { scope: "organization", schema: applyInput },
  async (ctx, i) => {
    const r = await applyTips(ctx, i);
    refresh();
    return r;
  },
);

const nightsInput = z.object({ ratePlanId: id, dates: nights });
export const dismissTipsAction = withPermission<[z.infer<typeof nightsInput>], number>(
  "ari:update_rate",
  { scope: "organization", schema: nightsInput },
  async (ctx, i) => {
    const n = await dismissTips(ctx, i.ratePlanId, i.dates);
    refresh();
    return n;
  },
);

export const releaseNightsAction = withPermission<[z.infer<typeof nightsInput>], void>(
  "ari:update_rate",
  { scope: "organization", schema: nightsInput },
  async (ctx, i) => {
    await releaseNights(ctx, i.ratePlanId, i.dates);
    refresh();
  },
);

const stopInput = z.object({
  ratePlanId: id.optional(),
  propertyId: id.optional(),
  restore: z.boolean(),
});
export const stopPricingAction = withPermission<
  [z.infer<typeof stopInput>],
  { plans: number; restored: number }
>("yield_rule:update", { scope: "organization", schema: stopInput }, async (ctx, i) => {
  const r = await stopPricing(ctx, i);
  refresh();
  return r;
});
