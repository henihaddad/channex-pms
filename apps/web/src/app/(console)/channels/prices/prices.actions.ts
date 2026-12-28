"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MAX_FEE_BPS, MAX_MARKUP_BPS, OTA_CHANNELS } from "@pms/core";
import {
  channelPricesView,
  retryChannelPrice,
  saveChannelPrices,
  type ChannelPricesView,
} from "@/server/channel-prices";
import { HttpProblem } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const channel = z.enum(OTA_CHANNELS);
const changes = z.object({
  fees: z
    .array(z.object({ channel, bps: z.number().int().min(0).max(MAX_FEE_BPS).nullable() }))
    .max(OTA_CHANNELS.length),
  markups: z
    .array(
      z.object({
        propertyId: z.string().uuid(),
        channel,
        bps: z.number().int().min(0).max(MAX_MARKUP_BPS),
      }),
    )
    .max(5_000),
});
const one = z.object({ propertyId: z.string().uuid(), channel });

/** What the page shows: done, or which rule said no. */
export type Outcome = { ok: true; sending: number } | { ok: false; code: string };

async function outcome(fn: () => Promise<{ sending: number }>): Promise<Outcome> {
  try {
    const r = await fn();
    revalidatePath("/channels", "layout");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

/** Prices on each channel (spec 06 §6.6a): fees, markups and where each of them stands. */
export const loadChannelPrices = withPermission<[], ChannelPricesView>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  (ctx) => channelPricesView(ctx),
);

export const saveChannelPricesAction = withPermission<[z.infer<typeof changes>], Outcome>(
  "yield_rule:update",
  {
    scope: "organization",
    schema: changes,
    subject: () => ({ kind: "channel_prices", id: "portfolio" }),
  },
  (ctx, i) => outcome(() => saveChannelPrices(ctx, i)),
);

export const retryChannelPriceAction = withPermission<[z.infer<typeof one>], Outcome>(
  "yield_rule:update",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    schema: one,
    subject: (i) => ({ kind: "channel_prices", id: i.propertyId }),
  },
  (ctx, i) =>
    outcome(async () => {
      await retryChannelPrice(ctx, i);
      return { sending: 1 };
    }),
);
