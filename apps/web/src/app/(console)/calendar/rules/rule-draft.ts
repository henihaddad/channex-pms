import {
  ruleProblems,
  WEEKDAYS,
  type OccupancyMeasure,
  type PricingRule,
  type RuleCondition,
  type RuleKind,
  type RuleProblem,
  type Weekday,
} from "@pms/core";
import { bpsToPercent, percentToBps } from "@/lib/amounts";

/**
 * A price rule while somebody edits it (spec 06 §6.5): every field as typed, and each kind of
 * condition with its own values, so trying another kind and coming back loses nothing. `ruleOf`
 * reads it; what does not read becomes a problem next to its field, never a guess.
 */

export type RuleFields = Pick<PricingRule, "name" | "condition" | "action" | "propertyIds">;

/** "At most 5", "at least 120", "between 3 and 10". */
export interface RangeDraft {
  bound: "max" | "min" | "between";
  min: string;
  max: string;
}

export interface RuleDraft {
  name: string;
  /** False while the name follows the condition; true once somebody typed one. */
  named: boolean;
  kind: RuleKind;
  dates: { from: string; to: string; yearly: boolean };
  days: Weekday[];
  lead: RangeDraft;
  booked: RangeDraft & { measure: OccupancyMeasure; within: string };
  gap: string;
  during: { on: boolean; from: string; to: string };
  price: { way: "up" | "down" | "same"; percent: string };
  stay: { op: "leave" | "atLeast" | "downTo"; nights: string };
  everywhere: boolean;
  chosen: string[];
}

const range = (min: number | null, max: number | null, like: RangeDraft): RangeDraft => ({
  bound: min === null ? "max" : max === null ? "min" : "between",
  min: min === null ? like.min : String(min),
  max: max === null ? like.max : String(max),
});

/** The fields of a rule, with sensible values behind the kinds it does not use. */
export function draftOf(rule: RuleFields | null, today: string): RuleDraft {
  const year = today.slice(0, 4);
  const draft: RuleDraft = {
    name: rule?.name ?? "",
    named: !!rule?.name,
    kind: "weekday",
    dates: { from: `${year}-06-15`, to: `${year}-09-15`, yearly: true },
    days: ["fr", "sa"],
    lead: { bound: "max", min: "3", max: "7" },
    booked: { measure: "around", bound: "min", min: "75", max: "90", within: "60" },
    gap: "3",
    during: { on: false, from: `${year}-06-01`, to: `${year}-08-31` },
    price: { way: "up", percent: "10" },
    stay: { op: "leave", nights: "2" },
    everywhere: rule ? rule.propertyIds === null : true,
    chosen: [...(rule?.propertyIds ?? [])],
  };
  if (!rule) return draft;
  const { condition: c, action: a } = rule;
  draft.kind = c.kind;
  if (c.kind !== "dates" && c.during)
    draft.during = { on: true, from: c.during.from, to: c.during.to };
  switch (c.kind) {
    case "dates":
      draft.dates = { from: c.from, to: c.to, yearly: c.yearly };
      break;
    case "weekday":
      draft.days = [...c.days];
      break;
    case "lead_time":
      draft.lead = range(c.minDays, c.maxDays, draft.lead);
      break;
    case "occupancy":
      draft.booked = {
        ...range(c.minPct, c.maxPct, draft.booked),
        measure: c.measure,
        within: c.withinDays === null ? "" : String(c.withinDays),
      };
      break;
    case "gap":
      draft.gap = String(c.maxNights);
      break;
  }
  draft.price = {
    way: a.adjustBps > 0 ? "up" : a.adjustBps < 0 ? "down" : "same",
    percent: a.adjustBps === 0 ? draft.price.percent : bpsToPercent(Math.abs(a.adjustBps)),
  };
  if (a.minStay) draft.stay = { op: a.minStay.op, nights: String(a.minStay.nights) };
  return draft;
}

/** Digits as an Arabic keyboard types them read as well. */
const latin = (s: string): string =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/٫/g, ".");
/** A whole number, or NaN for anything else: `ruleProblems` refuses it where it matters. */
const int = (s: string): number => (/^\s*\d+\s*$/.test(latin(s)) ? Number(latin(s)) : NaN);

function conditionOf(d: RuleDraft): RuleCondition {
  const during = d.during.on ? { from: d.during.from, to: d.during.to, yearly: true } : null;
  const low = (r: RangeDraft) => (r.bound === "max" ? null : int(r.min));
  const high = (r: RangeDraft) => (r.bound === "min" ? null : int(r.max));
  switch (d.kind) {
    case "dates":
      return { kind: "dates", ...d.dates };
    case "weekday":
      return { kind: "weekday", days: WEEKDAYS.filter((x) => d.days.includes(x)), during };
    case "lead_time":
      return { kind: "lead_time", minDays: low(d.lead), maxDays: high(d.lead), during };
    case "occupancy":
      return {
        kind: "occupancy",
        measure: d.booked.measure,
        minPct: low(d.booked),
        maxPct: high(d.booked),
        withinDays: d.booked.within.trim() === "" ? null : int(d.booked.within),
        during,
      };
    case "gap":
      return { kind: "gap", maxNights: int(d.gap), during };
  }
}

/** The rule as typed so far, with everything still wrong with it. */
export function readDraft(d: RuleDraft): {
  rule: RuleFields;
  problems: Array<RuleProblem | "listings">;
} {
  // raising or lowering by nothing is a field left open, not a wish
  const bps = percentToBps(latin(d.price.percent)) || NaN;
  const rule: RuleFields = {
    name: d.name.trim(),
    condition: conditionOf(d),
    action: {
      adjustBps: d.price.way === "same" ? 0 : d.price.way === "up" ? bps : -bps,
      minStay: d.stay.op === "leave" ? null : { op: d.stay.op, nights: int(d.stay.nights) },
    },
    propertyIds: d.everywhere ? null : d.chosen,
  };
  return {
    rule,
    problems: [
      ...ruleProblems(rule),
      ...(rule.propertyIds?.length === 0 ? (["listings"] as const) : []),
    ],
  };
}
