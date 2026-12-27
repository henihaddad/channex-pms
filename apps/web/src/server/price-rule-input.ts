import { z } from "zod";
import {
  OCCUPANCY_MEASURES,
  ruleProblems,
  WEEKDAYS,
  type PricingRule,
  type RuleProblem,
} from "@pms/core";

/**
 * A price rule as a form or an API sends it (spec 06 §6.5). The schema checks its shape; what the
 * numbers mean, and which are out of range, is `ruleProblems` in the domain.
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const span = z.object({ from: date, to: date, yearly: z.boolean() });
const during = span.nullable().optional();
const count = z.number().int();

const condition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dates"), ...span.shape }),
  z.object({ kind: z.literal("weekday"), days: z.array(z.enum(WEEKDAYS)).max(7), during }),
  z.object({
    kind: z.literal("lead_time"),
    minDays: count.nullable(),
    maxDays: count.nullable(),
    during,
  }),
  z.object({
    kind: z.literal("occupancy"),
    measure: z.enum(OCCUPANCY_MEASURES),
    minPct: count.nullable(),
    maxPct: count.nullable(),
    withinDays: count.nullable(),
    during,
  }),
  z.object({ kind: z.literal("gap"), maxNights: count, during }),
]);

export const priceRuleSchema = z.object({
  name: z.string().trim().max(200),
  condition,
  action: z.object({
    adjustBps: count,
    minStay: z.object({ op: z.enum(["atLeast", "downTo"]), nights: count }).nullable(),
  }),
  /** Null is every listing, today's and tomorrow's. */
  propertyIds: z.array(z.uuid()).max(500).nullable(),
});
export type PriceRuleInput = z.infer<typeof priceRuleSchema>;

/** Everything wrong with a rule somebody sent, `listings` when it names none. */
export function priceRuleProblems(
  rule: Pick<PricingRule, "name" | "condition" | "action" | "propertyIds">,
): Array<RuleProblem | "listings"> {
  return [
    ...ruleProblems(rule),
    ...(rule.propertyIds?.length === 0 ? (["listings"] as const) : []),
  ];
}
