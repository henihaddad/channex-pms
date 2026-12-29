import { z } from "zod";
import { checkPlan, MAX_PARTS, PAYING_CHANNELS } from "@pms/core";

/**
 * A payment plan as a form or an API sends it (spec 10 §10.4c). The schema checks its shape; what
 * the days and the amounts mean, and which are out of range, is `checkPlan` in the domain.
 */
const count = z.number().int();
const minor = count.min(0).max(1_000_000_000);

export const paymentPlanSchema = z.object({
  name: z.string().trim().max(120),
  parts: z
    .array(
      z.object({
        /** A part that is there already keeps its id; a new one gets its own. */
        id: z.uuid().optional(),
        trigger: z.enum(["confirmation", "before_arrival", "after_arrival"]),
        offsetDays: count,
        amount: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("percent"), percentBps: count }),
          z.object({ kind: z.literal("fixed"), amountMinor: minor }),
          z.object({ kind: z.literal("remainder") }),
        ]),
      }),
    )
    .max(MAX_PARTS + 1),
  keepCard: z.boolean(),
  deposit: z
    .object({ amountMinor: minor, opensDaysBefore: count, returnDaysAfter: count })
    .nullable(),
  /** What the amounts are in; null when the plan has only shares. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  /** Empty is every listing, today's and tomorrow's. */
  propertyIds: z.array(z.uuid()).max(500),
  /** Empty is every channel whose guests pay the host. */
  channels: z.array(z.string().pipe(z.enum(PAYING_CHANNELS))),
  enabled: z.boolean(),
});
export type PaymentPlanInput = z.input<typeof paymentPlanSchema>;

/** What is wrong with a plan somebody sent, by the code its form shows words for. */
export function paymentPlanProblem(plan: PaymentPlanInput): string | null {
  const r = checkPlan(plan);
  return r.ok ? null : r.error.code.replace("payment_plan.", "");
}
