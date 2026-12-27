"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { applyCellEdits } from "@/server/ari";
import { HttpProblem } from "@/server/errors";
import { withPermission } from "@/server/with-permission";
import {
  applySmartPricing,
  bulkSmartPricing,
  copySmartPricing,
  saveSmartPricing,
  setUpSmartPricing,
  smartPlan,
  undoSmartPricing,
  type ApplyResult,
} from "@/server/smart-pricing";

const night = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const plan = z.object({ propertyId: z.string().uuid(), ratePlanId: z.string().uuid() });
type PlanRef = z.infer<typeof plan>;

const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
const atPlan = {
  ...atProperty,
  subject: (i: PlanRef) => ({ kind: "rate_plan", id: i.ratePlanId }),
};

// the calendar, the home page and both smart pricing pages all show these prices
const refresh = () => revalidatePath("/", "layout");

/** What the page shows: the result, or which rule said no (every check runs before any write). */
export type Outcome<T> = ({ ok: true } & T) | { ok: false; code: string };
async function outcome<T extends object>(fn: () => Promise<T>): Promise<Outcome<T>> {
  try {
    const r = await fn();
    refresh();
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

const saveInput = plan.extend({ settings: z.record(z.string(), z.unknown()) });

/** Save one listing's rules; in Automatic they take effect in the same step. */
export const saveSmartPricingAction = withPermission<
  [z.infer<typeof saveInput>],
  Outcome<ApplyResult>
>("yield_rule:update", { ...atPlan, schema: saveInput }, (ctx, i) =>
  outcome(async () =>
    saveSmartPricing(ctx, await smartPlan(ctx, i.propertyId, i.ratePlanId), i.settings),
  ),
);

const applyInput = plan.extend({
  dates: z.array(night).min(1).max(400).optional(),
  handBack: z.boolean().optional(),
});

/** Put the suggested prices in the calendar: all of them, or the ticked nights. */
export const applySmartPricingAction = withPermission<
  [z.infer<typeof applyInput>],
  Outcome<ApplyResult>
>("ari:bulk_execute", { ...atPlan, schema: applyInput }, (ctx, i) =>
  outcome(async () =>
    applySmartPricing(ctx, await smartPlan(ctx, i.propertyId, i.ratePlanId), {
      ...(i.dates ? { dates: i.dates } : {}),
      ...(i.handBack ? { handBack: true } : {}),
    }),
  ),
);

const undoInput = z.object({ propertyId: z.string().uuid(), operationId: z.string().uuid() });

/** Put the nights of one run back the way they were. */
export const undoSmartPricingAction = withPermission<
  [z.infer<typeof undoInput>],
  Outcome<{ nights: number }>
>("ari:bulk_execute", { ...atProperty, schema: undoInput }, (ctx, i) =>
  outcome(() => undoSmartPricing(ctx, i.propertyId, i.operationId)),
);

const priceInput = plan.extend({ date: night, priceMinor: z.number().int().min(1).max(1e9) });

/** "Set my own price": a hand-typed price, which smart pricing then leaves alone (YR-5). */
export const setNightPriceAction = withPermission<
  [z.infer<typeof priceInput>],
  Outcome<{ operationId: string | null }>
>("ari:update_rate", { ...atPlan, schema: priceInput }, (ctx, i) =>
  outcome(async () => {
    const edit = { ratePlanId: i.ratePlanId, date: i.date, values: { rate: i.priceMinor } };
    return { operationId: (await applyCellEdits(ctx, i.propertyId, [edit], "manual")).undoId };
  }),
);

const copyInput = z.object({
  ratePlanId: z.string().uuid(),
  to: z.array(z.string().uuid()).min(1).max(500),
});

/** Use this listing's rules on others; each keeps its own prices, limits and mode. */
export const copySmartPricingAction = withPermission<
  [z.infer<typeof copyInput>],
  Outcome<{ copied: number }>
>("yield_rule:update", { scope: "organization", schema: copyInput }, (ctx, i) =>
  outcome(() => copySmartPricing(ctx, i.ratePlanId, i.to)),
);

/** "Set up all listings": first numbers from each one's own prices, as suggestions. */
export const setUpSmartPricingAction = withPermission<[FormData], void>(
  "yield_rule:update",
  { scope: "organization", auditInput: () => ({ listings: "all" }) },
  async (ctx) => {
    await setUpSmartPricing(ctx);
    refresh();
  },
);

type BulkOutcome = Outcome<{ listings: number; nights: number; skipped: number }>;
const listings = z.array(z.string().uuid()).min(1).max(500);
const applyAllInput = z.object({ ratePlanIds: listings });

/** Put the suggested prices of every ticked listing in the calendar. */
export const applyAllSmartPricingAction = withPermission<
  [z.infer<typeof applyAllInput>],
  BulkOutcome
>("ari:bulk_execute", { scope: "organization", schema: applyAllInput }, (ctx, i) =>
  outcome(() => bulkSmartPricing(ctx, i.ratePlanIds, "apply")),
);

const modeInput = z.object({
  ratePlanIds: listings,
  mode: z.enum(["off", "suggest", "automatic"]),
});

/** Switch how smart pricing runs on every ticked listing. */
export const setSmartPricingModeAction = withPermission<[z.infer<typeof modeInput>], BulkOutcome>(
  "yield_rule:update",
  { scope: "organization", schema: modeInput },
  (ctx, i) => outcome(() => bulkSmartPricing(ctx, i.ratePlanIds, i.mode)),
);
