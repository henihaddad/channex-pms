"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  FEE_KINDS,
  FEE_UNITS,
  MAX_DISCOUNT_BPS,
  MAX_FEES,
  MAX_MARKUP_BPS,
  OTA_CHANNELS,
} from "@pms/core";
import type { ChargesChange, FeesOverview, OnAirbnb, SaveAnswer } from "@/components/fees/types";
import { airbnbLink, feesOverview, readAirbnb, saveCharges } from "@/server/fees";
import { withPermission } from "@/server/with-permission";

/**
 * Fees, discounts and taxes of direct stays (spec 10 §10.2b), for the owner-operator and the
 * revenue manager (spec 02). Taxes and Airbnb ask for their own right inside the save.
 */
const id = z.string().uuid();
const nights = z.number().int().min(1).max(365).nullable();
const share = z.number().int().min(0).max(MAX_DISCOUNT_BPS).nullable();
const days = z.number().int().min(1).max(730);

const change = z.object({
  propertyId: id,
  fees: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        kind: z.enum(FEE_KINDS),
        name: z.string().max(60).nullable(),
        amountMinor: z.number().int().min(0),
        per: z.enum(FEE_UNITS),
        includedGuests: z.number().int().min(1).max(50).nullable(),
        minNights: nights,
        maxNights: nights,
      }),
    )
    .max(MAX_FEES)
    .optional(),
  discounts: z
    .object({
      weeklyBps: share,
      monthlyBps: share,
      earlyBirdBps: share,
      earlyBirdDays: days,
      lastMinuteBps: share,
      lastMinuteDays: days,
    })
    .optional(),
  taxes: z
    .object({
      vatBps: z.number().int().min(0).max(10_000),
      vatIncluded: z.boolean().optional(),
      cityTaxPerPersonNightMinor: z.number().int().min(0),
      cityTaxMaxNights: z.number().int().min(1).max(365).nullable(),
    })
    .transform(({ vatIncluded, ...t }) => ({ ...t, vatIncluded: vatIncluded === true }))
    .optional(),
  airbnb: z.boolean().optional(),
  markupBps: z
    .partialRecord(z.enum(OTA_CHANNELS), z.number().int().min(0).max(MAX_MARKUP_BPS))
    .optional(),
  tell: z.array(z.enum(OTA_CHANNELS)).max(OTA_CHANNELS.length).optional(),
});

export const loadFeesOverview = withPermission<[], FeesOverview>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  async (ctx) => feesOverview(ctx),
);

export const saveChargesAction = withPermission<[ChargesChange[]], SaveAnswer>(
  "yield_rule:update",
  { scope: "organization", schema: z.array(change).min(1).max(500) },
  async (ctx, changes) => {
    const answer = await saveCharges(ctx, changes);
    revalidatePath("/calendar/fees");
    return answer;
  },
);

/** What the listing charges on Airbnb at this moment, asked of Airbnb when the panel opens. */
export const airbnbFeesAction = withPermission.outside<
  [string],
  { channelId: string; listingId: string },
  OnAirbnb
>(
  "yield_rule:read",
  { scope: "organization", schema: id, audit: false },
  async (ctx, propertyId) => airbnbLink(ctx, propertyId),
  async (at) => readAirbnb(at),
);
