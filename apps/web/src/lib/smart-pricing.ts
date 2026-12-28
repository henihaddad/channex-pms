import {
  priceCurve,
  ruleMatches,
  type CurveNight,
  type NightFacts,
  type PricingGuardRails,
  type PricingRule,
  type RestrictionValues,
  type RuleBasis,
  type RuleChange,
  type RuleInput,
} from "@pms/core";

/**
 * Pieces of the smart pricing screens that run in the browser as well as on the server: the plain
 * form of a listing's nights, and how changed nights are grouped for reading (spec 06 §6.5).
 */

/** One plan of one listing, small and plain enough to send to a browser that runs the rules on it. */
export interface PreviewPlan {
  propertyId: string;
  title: string;
  currency: string;
  ratePlanId: string;
  planTitle: string;
  roundTo: number;
  rails: PricingGuardRails;
  holdHours: number | null;
  nowIso: string;
  nights: Array<{
    date: string;
    values: RestrictionValues;
    basis: RuleBasis | null;
    facts: NightFacts | null;
    editedAt: string | null;
  }>;
}

/** What `@pms/core` reads, from the plain form. */
export function ruleInput(p: PreviewPlan, rules: readonly PricingRule[]): RuleInput {
  const key = (date: string) => `${p.ratePlanId}|${date}`;
  return {
    propertyId: p.propertyId,
    rules,
    cells: p.nights.map((n) => ({ ratePlanId: p.ratePlanId, ...n })),
    facts: new Map(p.nights.flatMap((n) => (n.facts ? [[key(n.date), n.facts] as const] : []))),
    railsFor: () => p.rails,
    roundTo: p.roundTo,
    manualEditedAt: new Map(
      p.nights.flatMap((n) => (n.editedAt ? [[key(n.date), n.editedAt] as const] : [])),
    ),
    holdHours: p.holdHours,
    nowIso: p.nowIso,
  };
}

/** Lowest and highest of a line's nights; the same number twice when they are all alike. */
export interface Spread {
  low: number;
  high: number;
}

/** Neighbouring nights that change for the same reasons: one line instead of ten. */
export interface NightGroup {
  ratePlanId: string;
  from: string;
  /** The last night, included. */
  to: string;
  nights: number;
  before: Spread;
  after: Spread;
  minStay: { was: number; now: number };
  /** The rules at work, in the order they are explained; none when a night goes back to its own price. */
  names: string[];
  /** What the change adds if all of them sell. */
  upliftMinor: number;
  /** Average change against the price before, in basis points. */
  changeBps: number;
}

export interface NightChange {
  ratePlanId: string;
  date: string;
  before: { rate: number | null; minStay: number };
  after: { rate: number | null; minStay: number };
  names: readonly string[];
}

const nextDay = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

const spread = (values: readonly number[]): Spread => ({
  low: Math.min(...values),
  high: Math.max(...values),
});
const total = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
/** What a set of nights adds together, and by how much on average. */
function sumUp(nights: readonly NightChange[]) {
  const before = total(nights.map((n) => n.before.rate ?? 0));
  const upliftMinor = total(nights.map((n) => n.after.rate ?? 0)) - before;
  return {
    upliftMinor,
    changeBps: before === 0 ? 0 : Math.round((upliftMinor * 10_000) / before),
  };
}
const reasonOf = (n: Pick<NightChange, "names">): string => n.names.join("\u0000");

/** Changes in date order, neighbours that change for the same reasons put together. */
export function groupNights(nights: readonly NightChange[]): NightGroup[] {
  const sorted = [...nights].sort(
    (a, b) => a.ratePlanId.localeCompare(b.ratePlanId) || a.date.localeCompare(b.date),
  );
  const lines: NightChange[][] = [];
  for (const n of sorted) {
    const line = lines.at(-1);
    const last = line?.at(-1);
    if (
      last &&
      last.ratePlanId === n.ratePlanId &&
      nextDay(last.date) === n.date &&
      last.before.minStay === n.before.minStay &&
      last.after.minStay === n.after.minStay &&
      reasonOf(last) === reasonOf(n)
    )
      line!.push(n);
    else lines.push([n]);
  }
  return lines
    .map((line): NightGroup => {
      const [first] = line;
      return {
        ratePlanId: first!.ratePlanId,
        from: first!.date,
        to: line.at(-1)!.date,
        nights: line.length,
        before: spread(line.map((n) => n.before.rate ?? 0)),
        after: spread(line.map((n) => n.after.rate ?? 0)),
        minStay: { was: first!.before.minStay, now: first!.after.minStay },
        names: [...first!.names],
        ...sumUp(line),
      };
    })
    .sort((a, b) => a.from.localeCompare(b.from));
}

/** Every night that changes for one reason: "High season, Weekends". */
export interface ReasonGroup {
  names: string[];
  nights: number;
  upliftMinor: number;
  changeBps: number;
  minStayNights: number;
  groups: NightGroup[];
}

/** The reasons for a list of changes, the one with most nights first: how a person reviews them. */
export function groupByReason(nights: readonly NightChange[]): ReasonGroup[] {
  const by = new Map<string, NightChange[]>();
  for (const n of nights) {
    const list = by.get(reasonOf(n));
    if (list) list.push(n);
    else by.set(reasonOf(n), [n]);
  }
  return [...by.values()]
    .map((list) => ({
      names: [...list[0]!.names],
      nights: list.length,
      minStayNights: list.filter((n) => n.before.minStay !== n.after.minStay).length,
      groups: groupNights(list),
      ...sumUp(list),
    }))
    .sort((a, b) => b.nights - a.nights);
}

/** What a run would write; a night going back to its own price has no rule to name. */
export const runChanges = (changes: readonly RuleChange[]): NightChange[] =>
  changes.map((c) => ({
    ratePlanId: c.ratePlanId,
    date: c.date,
    before: c.before,
    after: c.after,
    names: (c.basis?.steps ?? []).map((s) => s.name),
  }));

/** What the rules do to the nights they price now, against each night's own price. */
export const curveChanges = (ratePlanId: string, curve: readonly CurveNight[]): NightChange[] =>
  curve
    .filter((n) => n.steps.length > 0)
    .map((n) => ({
      ratePlanId,
      date: n.date,
      before: { rate: n.own, minStay: n.ownMinStay },
      after: { rate: n.rate, minStay: n.minStay },
      names: n.steps.map((s) => s.name),
    }));

export interface RuleEffect {
  /** Nights the rule has a part in. */
  nights: number;
  /** Average change of the price on those nights, in basis points of the price without the rule. */
  averageBps: number;
  /** What it adds if every one of them sells. */
  upliftMinor: number;
  minStayNights: number;
  stopped: number;
}

/** One rule's own part: the same nights with it and without it. */
export function ruleEffect(
  without: readonly CurveNight[],
  withRule: readonly CurveNight[],
  ruleId: string,
): RuleEffect {
  const before = new Map(without.map((n) => [n.date, n]));
  const out: RuleEffect = {
    nights: 0,
    averageBps: 0,
    upliftMinor: 0,
    minStayNights: 0,
    stopped: 0,
  };
  let sum = 0;
  for (const n of withRule) {
    if (!n.steps.some((s) => s.ruleId === ruleId)) continue;
    const was = before.get(n.date);
    out.nights += 1;
    if (n.stopped) out.stopped += 1;
    if (was && was.minStay !== n.minStay) out.minStayNights += 1;
    if (n.rate === null || !was?.rate) continue;
    out.upliftMinor += n.rate - was.rate;
    sum += Math.round(((n.rate - was.rate) * 10_000) / was.rate);
  }
  if (out.nights > 0) out.averageBps = Math.round(sum / out.nights);
  return out;
}

export interface RulePreview {
  /** The listing's nights with the rule in place. */
  curve: CurveNight[];
  effect: RuleEffect;
  /** The nights it changes, against the price they would have without it. */
  groups: NightGroup[];
  /** Whether the rule is for this listing at all. */
  forListing: boolean;
  /** Another rule of the same kind that counts instead on some nights this one fits. */
  beaten: { name: string; nights: number } | null;
}

/** A rule somebody is writing, next to the rules that are already on (YR-4). */
export function previewRule(
  plan: PreviewPlan,
  others: readonly PricingRule[],
  rule: PricingRule,
): RulePreview {
  const without = priceCurve(ruleInput(plan, others), plan.ratePlanId);
  const curve = priceCurve(ruleInput(plan, [...others, rule]), plan.ratePlanId);
  const was = new Map(without.map((n) => [n.date, n]));
  const facts = new Map(plan.nights.map((n) => [n.date, n.facts]));
  const forListing = rule.propertyIds?.includes(plan.propertyId) ?? true;
  const beaten = new Map<string, number>();
  const changed: NightChange[] = [];
  for (const n of curve) {
    const before = was.get(n.date)!;
    if (n.steps.some((s) => s.ruleId === rule.id)) {
      if (n.rate !== before.rate || n.minStay !== before.minStay)
        changed.push({
          ratePlanId: plan.ratePlanId,
          date: n.date,
          before: { rate: before.rate, minStay: before.minStay },
          after: { rate: n.rate, minStay: n.minStay },
          names: [],
        });
      continue;
    }
    const known = facts.get(n.date);
    const winner = n.steps.find((s) => s.kind === rule.condition.kind);
    if (winner && known && forListing && ruleMatches(rule, known))
      beaten.set(winner.name, (beaten.get(winner.name) ?? 0) + 1);
  }
  const [top] = [...beaten].sort((a, b) => b[1] - a[1]);
  return {
    curve,
    effect: ruleEffect(without, curve, rule.id),
    groups: groupNights(changed),
    forListing,
    beaten: top ? { name: top[0], nights: top[1] } : null,
  };
}
