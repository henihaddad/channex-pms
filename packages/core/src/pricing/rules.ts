import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/sort.js";
import { WEEKDAYS, type RateCell, type RestrictionValues, type Weekday } from "../inventory/ari.js";
import type { PriceRounding } from "./defaults.js";
import type { PricingGuardRails } from "./types.js";

/**
 * Smart pricing (spec 06 §6.5): rules a host can read, that raise and lower the price of a
 * night and can always say why. Personas: the owner-operator who prices by hand today and the
 * `revenue_manager` of spec 02.
 *
 * Three properties hold everywhere and are tested as such:
 * - a price is always computed from the night's own price (its *base*), never from the price a
 *   rule set before, so running the rules twice changes nothing;
 * - a rail is never crossed, and a night that stopped at one says so;
 * - the price can be read back as a sum: base, then one step per kind of rule.
 */

export const RULE_KINDS = ["dates", "weekday", "lead_time", "occupancy", "gap"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** Which nights an occupancy rule looks at to say how busy a night is. */
export const OCCUPANCY_MEASURES = ["night", "around", "city"] as const;
/**
 * - `night`: the rooms of this property that night (a hotel, a guesthouse);
 * - `around`: this property over the week before and the week after (one flat);
 * - `city`: every listing of the organization in the same city that night (a portfolio).
 */
export type OccupancyMeasure = (typeof OCCUPANCY_MEASURES)[number];

/** A stretch of the calendar, both ends included; `yearly` repeats it every year. */
export interface DateSpan {
  from: string;
  to: string;
  yearly: boolean;
}

export type RuleCondition =
  | ({ kind: "dates" } & DateSpan)
  | { kind: "weekday"; days: readonly Weekday[]; during?: DateSpan | null }
  | {
      kind: "lead_time";
      /** Nights at least this many days away (book far ahead). */
      minDays: number | null;
      /** Nights at most this many days away (last minute). */
      maxDays: number | null;
      during?: DateSpan | null;
    }
  | {
      kind: "occupancy";
      measure: OccupancyMeasure;
      minPct: number | null;
      maxPct: number | null;
      /** Only nights at most this many days away. */
      withinDays: number | null;
      during?: DateSpan | null;
    }
  | {
      kind: "gap";
      /** Free nights between two bookings, at most this many. */
      maxNights: number;
      during?: DateSpan | null;
    };

export interface RuleAction {
  /** Signed basis points on the price: 1200 is +12 %, −1500 is −15 %, 0 leaves it alone. */
  adjustBps: number;
  /**
   * `atLeast` asks for longer stays, `downTo` accepts shorter ones. A gap rule needs neither:
   * it always accepts a stay that fits the gap.
   */
  minStay: { op: "atLeast" | "downTo"; nights: number } | null;
}

export interface PricingRule {
  id: string;
  version: number;
  name: string;
  condition: RuleCondition;
  action: RuleAction;
  /** Null: every property. A rule for chosen properties wins over one for all of them. */
  propertyIds: readonly string[] | null;
  enabled: boolean;
}

/** One line of "why this price". */
export interface RuleStep {
  ruleId: string;
  version: number;
  name: string;
  kind: RuleKind;
  adjustBps: number;
  minStay?: number;
}

export type RailStop = "floor" | "ceiling" | "max_change";

/**
 * What the rules changed on a night, kept with the night: the values it had before (`base`, only
 * the fields rules set), and the steps from them to the price on sale. Null when no rule touches
 * the night. `pinned` is a person saying "keep my price here".
 */
export interface RuleBasis {
  base: { rate?: number; rates?: Record<string, number>; minStay?: number };
  steps: RuleStep[];
  stopped?: RailStop;
  pinned?: boolean;
}

/**
 * The basis without its references: what a screen needs to say why a night costs what it costs.
 * It travels with every rule-priced night of the calendar, so it carries nothing else.
 */
export interface NightRules {
  base: { rate?: number; minStay?: number };
  steps: ReadonlyArray<Pick<RuleStep, "name" | "kind" | "adjustBps" | "minStay">>;
  stopped?: RailStop;
  pinned?: boolean;
}

export function nightRules(basis: RuleBasis | null | undefined): NightRules | undefined {
  if (!basis) return undefined;
  const { rate, minStay } = basis.base;
  return {
    base: {
      ...(rate !== undefined ? { rate } : {}),
      ...(minStay !== undefined ? { minStay } : {}),
    },
    steps: basis.steps.map((s) => ({
      name: s.name,
      kind: s.kind,
      adjustBps: s.adjustBps,
      ...(s.minStay !== undefined ? { minStay: s.minStay } : {}),
    })),
    ...(basis.stopped ? { stopped: basis.stopped } : {}),
    ...(basis.pinned ? { pinned: true } : {}),
  };
}

/**
 * What is left of it once somebody else writes the night: a price typed by hand becomes the
 * night's own price, a minimum stay the rules set stays theirs, and the reverse. The calendar
 * shows it at once; the database does the same (`rate_rules_after_edit`).
 */
export function rulesAfterEdit(
  rules: NightRules | undefined,
  edited: RestrictionValues,
): NightRules | undefined {
  if (!rules) return undefined;
  const priced = edited.rate !== undefined || edited.rates !== undefined;
  const { rate, minStay } = rules.base;
  const base = {
    ...(rate !== undefined && !priced ? { rate } : {}),
    ...(minStay !== undefined && edited.minStay === undefined ? { minStay } : {}),
  };
  if (Object.keys(base).length === 0 && !rules.pinned) return undefined;
  const { stopped, ...rest } = rules;
  return { ...rest, base, ...(stopped && !priced ? { stopped } : {}) };
}

/**
 * A cell on its way to the calendar with the rule basis it brings along: a run of the rules, or
 * an undo that puts a night back exactly as it was. Without `basis` the writer is somebody else,
 * and the values it writes become the night's own.
 */
export interface BasedRateCell extends RateCell {
  basis?: RuleBasis | null;
  /**
   * What wrote the night before, when no person did. An undo gives that back too: otherwise the
   * night counts as priced by hand, and the corrected file leaves it alone (YR-5).
   */
  source?: string;
}

/**
 * The basis of a night after an undo gives some of its fields back: for those fields what the
 * night had before, for the others what it has now. Undoing a price typed by hand puts the night
 * back under its rules without disturbing a minimum stay somebody has changed since.
 */
export function restoredBasis(
  before: RuleBasis | null | undefined,
  now: RuleBasis | null | undefined,
  fields: readonly (keyof RestrictionValues)[],
): RuleBasis | null {
  const price = fields.includes("rate") || fields.includes("rates");
  const stay = fields.includes("minStay");
  const priceFrom = price ? before : now;
  const stayFrom = stay ? before : now;
  const base: RuleBasis["base"] = {
    ...(priceFrom?.base.rate === undefined ? {} : { rate: priceFrom.base.rate }),
    ...(priceFrom?.base.rates === undefined ? {} : { rates: priceFrom.base.rates }),
    ...(stayFrom?.base.minStay === undefined ? {} : { minStay: stayFrom.base.minStay }),
  };
  const pinned = now?.pinned === true;
  if (Object.keys(base).length === 0) return pinned ? { base: {}, steps: [], pinned: true } : null;
  const steps = (base.rate === undefined ? stayFrom : priceFrom)?.steps ?? [];
  const stopped = priceFrom?.stopped;
  return {
    base,
    steps,
    ...(stopped && base.rate !== undefined ? { stopped } : {}),
    ...(pinned ? { pinned: true } : {}),
  };
}

/** What a rule needs to know about a night. */
export interface NightFacts {
  date: string;
  /** Days from today (the property's) to the night: 0 is tonight. */
  daysAhead: number;
  /** Booked share in whole percent, or null when there was nothing to sell. */
  occupancyPct: Record<OccupancyMeasure, number | null>;
  /** The night sits in a run of free nights closed on both sides; `left` counts to its end. */
  gap: { length: number; left: number } | null;
}

export const MAX_RULE_RAISE_BPS = 30_000;
export const MAX_RULE_CUT_BPS = 9_000;
const MAX_NIGHTS = 90;
const MAX_DAYS = 730;

const weekdayOf = (iso: string): Weekday => WEEKDAYS[LocalDate.parse(iso).dayOfWeek - 1]!;

/** Whether a night falls in a span; a yearly span compares month and day, and may cross New Year. */
export function inSpan(date: string, span: DateSpan): boolean {
  if (!span.yearly) return date >= span.from && date <= span.to;
  const md = date.slice(5);
  const from = span.from.slice(5);
  const to = span.to.slice(5);
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

/** Does this rule speak about this night? */
export function ruleMatches(rule: PricingRule, facts: NightFacts): boolean {
  if (!rule.enabled) return false;
  const c = rule.condition;
  if (c.kind !== "dates" && c.during && !inSpan(facts.date, c.during)) return false;
  switch (c.kind) {
    case "dates":
      return inSpan(facts.date, c);
    case "weekday":
      return c.days.includes(weekdayOf(facts.date));
    case "lead_time":
      return (
        (c.minDays === null || facts.daysAhead >= c.minDays) &&
        (c.maxDays === null || facts.daysAhead <= c.maxDays)
      );
    case "occupancy": {
      if (c.withinDays !== null && facts.daysAhead > c.withinDays) return false;
      const pct = facts.occupancyPct[c.measure];
      if (pct === null) return false;
      return (c.minPct === null || pct >= c.minPct) && (c.maxPct === null || pct <= c.maxPct);
    }
    case "gap":
      return facts.gap !== null && facts.gap.length <= c.maxNights;
  }
}

/**
 * How precise a rule is: smaller is more precise. Within one kind the most precise rule wins, so
 * "within 3 days" beats "within 14 days" without anybody numbering priorities.
 */
function width(c: RuleCondition): number {
  const span = (s: DateSpan) => {
    const days = LocalDate.parse(s.from).daysUntil(LocalDate.parse(s.to));
    return s.yearly && days < 0 ? days + 365 : days;
  };
  const narrowed = c.kind !== "dates" && c.during ? -100_000 : 0;
  switch (c.kind) {
    case "dates":
      return span(c);
    case "weekday":
      return narrowed + c.days.length;
    case "lead_time":
      return narrowed + (c.maxDays ?? 10_000) - (c.minDays ?? 0);
    case "occupancy":
      return narrowed + ((c.maxPct ?? 100) - (c.minPct ?? 0)) * 1000 + (c.withinDays ?? MAX_DAYS);
    case "gap":
      return narrowed + c.maxNights;
  }
}

/** The one rule of each kind that counts for a night, in the order the price is explained. */
export function winningRules(
  rules: readonly PricingRule[],
  facts: NightFacts,
  propertyId: string,
): PricingRule[] {
  const out: PricingRule[] = [];
  for (const kind of RULE_KINDS) {
    let best: PricingRule | null = null;
    for (const r of rules) {
      if (r.condition.kind !== kind) continue;
      if (r.propertyIds && !r.propertyIds.includes(propertyId)) continue;
      if (!ruleMatches(r, facts)) continue;
      if (!best || precedes(r, best)) best = r;
    }
    if (best) out.push(best);
  }
  return out;
}
/** Chosen properties before all of them, then the more precise condition, then the list order. */
function precedes(a: PricingRule, b: PricingRule): boolean {
  const scoped = Number(b.propertyIds !== null) - Number(a.propertyIds !== null);
  if (scoped !== 0) return scoped < 0;
  return width(a.condition) < width(b.condition);
}

/** `minor × (10 000 + bps) / 10 000`, half up, exact: no float ever holds an amount (rule 4). */
const adjust = (minor: number, bps: number): number =>
  Number((BigInt(minor) * BigInt(10_000 + bps) * 2n + 10_000n) / 20_000n);

export interface PriceNightOptions {
  rails: PricingGuardRails;
  /** The property's rounding, in minor units: 1 keeps cents, 100 is a whole euro. */
  roundTo: number;
}

/** The rounding setting of a property as a step in minor units (spec 06 §6.6). */
export function roundingStep(rounding: PriceRounding, exponent: number): number {
  if (rounding === "none") return 1;
  return 10 ** exponent * (rounding === "five" ? 5 : 1);
}

export interface PricedNight {
  rate: number;
  minStay: number;
  steps: RuleStep[];
  stopped: RailStop | null;
}

/**
 * The price and minimum stay of one night: its base, then one step per winning rule, then the
 * rails. A rail stops a move, it never causes one: a night already below the lowest price is not
 * raised by a discount.
 */
export function priceNight(
  base: { rate: number; minStay: number },
  facts: NightFacts,
  rules: readonly PricingRule[],
  propertyId: string,
  opts: PriceNightOptions,
): PricedNight {
  const winners = winningRules(rules, facts, propertyId);
  const steps: RuleStep[] = [];
  let rate = base.rate;
  let atLeast = base.minStay;
  let downTo = Number.POSITIVE_INFINITY;
  for (const r of winners) {
    rate = adjust(rate, r.action.adjustBps);
    const step: RuleStep = {
      ruleId: r.id,
      version: r.version,
      name: r.name,
      kind: r.condition.kind,
      adjustBps: r.action.adjustBps,
    };
    if (r.condition.kind === "gap") downTo = Math.min(downTo, facts.gap!.left);
    if (r.action.minStay?.op === "atLeast") atLeast = Math.max(atLeast, r.action.minStay.nights);
    if (r.action.minStay?.op === "downTo") downTo = Math.min(downTo, r.action.minStay.nights);
    steps.push(step);
  }
  const minStay = Math.max(1, Math.min(atLeast, downTo));
  const railed = applyRails(base.rate, rate, opts);
  // a step that asked for this minimum stay carries it, so the night can say who set it
  if (minStay !== base.minStay)
    for (const [i, r] of winners.entries()) {
      const asked =
        r.condition.kind === "gap" && r.action.minStay === null
          ? facts.gap!.left
          : (r.action.minStay?.nights ?? null);
      if (asked === minStay) steps[i]!.minStay = minStay;
    }
  // a step that ends up changing nothing is not part of the explanation
  const kept = steps.filter((s) => s.adjustBps !== 0 || s.minStay !== undefined);
  return { rate: railed.rate, minStay, steps: kept, stopped: railed.stopped };
}

function applyRails(
  base: number,
  wanted: number,
  { rails, roundTo }: PriceNightOptions,
): { rate: number; stopped: RailStop | null } {
  if (wanted === base) return { rate: base, stopped: null };
  const up = wanted > base;
  let limit: number | null = null;
  let reason: RailStop | null = null;
  const tighten = (at: number, why: RailStop) => {
    if (limit === null || (up ? at < limit : at > limit)) {
      limit = at;
      reason = why;
    }
  };
  if (rails.maxChangeBps != null)
    tighten(
      adjust(base, up ? rails.maxChangeBps : -Math.min(rails.maxChangeBps, 10_000)),
      "max_change",
    );
  // the floor and the ceiling stop a move; they never push a price that was outside already
  if (up && rails.ceilingMinor != null) tighten(Math.max(base, rails.ceilingMinor), "ceiling");
  if (!up && rails.floorMinor != null) tighten(Math.min(base, rails.floorMinor), "floor");
  const rounded = Math.floor((wanted * 2 + roundTo) / (roundTo * 2)) * roundTo;
  // rounding never carries a price to the other side of its base
  const moved = up ? Math.max(base, rounded) : Math.max(0, Math.min(base, rounded));
  if (limit !== null && (up ? moved > limit : moved < limit))
    return { rate: limit, stopped: reason };
  return { rate: moved, stopped: null };
}

// ---- facts ------------------------------------------------------------------------------------

/** One night of one room type, as the calendar knows it. */
export interface InventoryNight {
  date: string;
  /** Rooms that exist and are not blocked. */
  sellable: number;
  booked: number;
  /** What is still on sale (after holds). */
  available: number;
}

const pct = (booked: number, sellable: number): number | null =>
  sellable <= 0 ? null : Math.floor((Math.min(booked, sellable) * 100) / sellable);

/**
 * Free nights closed on both sides, per date. Yesterday counts as closed (nobody arrives in the
 * past); the end of the horizon does not. For several rooms a gap is a run of nights with rooms
 * left between two nights with none: any longer stay is impossible there too.
 */
export function gapsOf(
  nights: ReadonlyArray<Pick<InventoryNight, "date" | "available">>,
  today: string,
): Map<string, { length: number; left: number }> {
  const out = new Map<string, { length: number; left: number }>();
  const sorted = nights.filter((n) => n.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1));
  let run: string[] = [];
  let closedBefore = sorted[0]?.date === today;
  let previous: string | null = null;
  const next = (iso: string) => LocalDate.parse(iso).plusDays(1).toString();
  for (const n of sorted) {
    const continuous = previous === null || next(previous) === n.date;
    if (!continuous) {
      run = [];
      closedBefore = false;
    }
    if (n.available > 0) run.push(n.date);
    else {
      if (closedBefore && run.length > 0)
        run.forEach((d, i) => out.set(d, { length: run.length, left: run.length - i }));
      run = [];
      closedBefore = true;
    }
    previous = n.date;
  }
  return out;
}

/**
 * The facts of every night of a room type. `property` is the whole property's inventory (all its
 * room types), `city` that of every listing in the same city; both summed per date.
 */
export function nightFacts(input: {
  today: string;
  roomType: readonly InventoryNight[];
  property: ReadonlyMap<string, { sellable: number; booked: number }>;
  city: ReadonlyMap<string, { sellable: number; booked: number }>;
}): NightFacts[] {
  const today = LocalDate.parse(input.today);
  const gaps = gapsOf(input.roomType, input.today);
  return input.roomType
    .filter((n) => n.date >= input.today)
    .map((n) => {
      const date = LocalDate.parse(n.date);
      let sellable = 0;
      let booked = 0;
      for (let i = -7; i <= 7; i++) {
        const x = input.property.get(date.plusDays(i).toString());
        if (x) {
          sellable += x.sellable;
          booked += Math.min(x.booked, x.sellable);
        }
      }
      const night = input.property.get(n.date) ?? { sellable: 0, booked: 0 };
      const city = input.city.get(n.date) ?? night;
      return {
        date: n.date,
        daysAhead: today.daysUntil(date),
        occupancyPct: {
          night: pct(night.booked, night.sellable),
          around: pct(booked, sellable),
          city: pct(city.booked, city.sellable),
        },
        gap: gaps.get(n.date) ?? null,
      };
    });
}

// ---- the plan ----------------------------------------------------------------------------------

export type SmartPricingMode = "off" | "suggest" | "auto";
export const SMART_PRICING_MODES = ["off", "suggest", "auto"] as const;

/** One night of one base rate plan, as stored. */
export interface RuleCell {
  ratePlanId: string;
  date: string;
  values: RestrictionValues;
  basis: RuleBasis | null;
}

export interface PriceExplanation {
  /** The night's own price. */
  base: number;
  /** One line per rule, with the price after it. */
  steps: Array<{ name: string; kind: RuleKind; adjustBps: number; amount: number }>;
  /** The price on sale, after rounding and limits. */
  final: number;
  stopped: RailStop | null;
}

/** "Why this price": null when the rules did not set it. */
export function explainPrice(
  values: RestrictionValues,
  basis: NightRules | null | undefined,
): PriceExplanation | null {
  const base = basis?.base.rate;
  if (!basis || base === undefined || values.rate == null) return null;
  let amount = base;
  return {
    base,
    steps: basis.steps
      .filter((s) => s.adjustBps !== 0)
      .map((s) => {
        amount = adjust(amount, s.adjustBps);
        return { name: s.name, kind: s.kind, adjustBps: s.adjustBps, amount };
      }),
    final: values.rate,
    stopped: basis.stopped ?? null,
  };
}

/** "Why this minimum stay": null when the rules did not set it. */
export function explainMinStay(
  values: RestrictionValues,
  basis: NightRules | null | undefined,
): { base: number; final: number; by: string | null } | null {
  const base = basis?.base.minStay;
  if (!basis || base === undefined) return null;
  const by = basis.steps.find((s) => s.minStay !== undefined)?.name ?? null;
  return { base, final: values.minStay ?? 1, by };
}

export interface RuleChange {
  ratePlanId: string;
  date: string;
  /** Only the fields that change, for the calendar's writer and the channels. */
  values: RestrictionValues;
  /** What the night keeps to explain itself; null when it is back to its own price. */
  basis: RuleBasis | null;
  before: {
    rate: number;
    /** Prices per number of guests, when the plan has them. */
    rates?: Record<number, number>;
    minStay: number;
    basis: RuleBasis | null;
  };
  after: { rate: number; minStay: number };
  /** The night's own price. */
  baseRate: number;
}

export interface RulePlan {
  changes: RuleChange[];
  /** The explanation changed (a rule was renamed or replaced) but not the price. */
  relabels: Array<{ ratePlanId: string; date: string; basis: RuleBasis }>;
  /** Left alone: priced by hand inside the hold, or pinned. */
  held: number;
  /** Nights that would have gone further without a rail. */
  stopped: Record<RailStop, number>;
  raised: number;
  lowered: number;
  minStayChanged: number;
  /** Nights priced by a rule once the changes are applied. */
  priced: number;
  /** What the changes add if every one of these nights sells, against the prices on sale now. */
  upliftMinor: number;
}

/** The night's own price and minimum stay, under whatever the rules put on top. */
export function baseOf(cell: Pick<RuleCell, "values" | "basis">): {
  rate: number | null;
  rates: Record<string, number> | null;
  minStay: number;
} {
  const b = cell.basis?.base;
  return {
    rate: b?.rate ?? cell.values.rate ?? null,
    rates: b?.rates ?? cell.values.rates ?? null,
    minStay: b?.minStay ?? cell.values.minStay ?? 1,
  };
}

const sameBasis = (a: RuleBasis | null, b: RuleBasis | null): boolean =>
  canonical(a) === canonical(b);
/** Key order differs between what we write and what jsonb gives back. */
function canonical(b: RuleBasis | null): string {
  if (!b) return "";
  return JSON.stringify([
    b.base.rate ?? null,
    b.base.minStay ?? null,
    b.base.rates ? Object.entries(b.base.rates).sort(([a], [b]) => byText(a, b)) : null,
    b.stopped ?? null,
    b.steps.map((s) => [s.ruleId, s.version, s.name, s.kind, s.adjustBps, s.minStay ?? null]),
  ]);
}

/** What a run, a suggestion and a preview read about a property's future nights. */
export interface RuleInput {
  propertyId: string;
  rules: readonly PricingRule[];
  cells: readonly RuleCell[];
  /** `${ratePlanId}|${date}` → the facts of the night, only for nights still on sale. */
  facts: ReadonlyMap<string, NightFacts>;
  railsFor: (ratePlanId: string) => PricingGuardRails;
  roundTo: number;
  /** `${ratePlanId}|${date}` → when a person last wrote the night (YR-5). */
  manualEditedAt?: ReadonlyMap<string, string>;
  /** Null: a price set by hand is never touched. */
  holdHours: number | null;
  nowIso: string;
}

/** A price somebody set by hand inside the hold window (YR-5). */
function isHeld(input: RuleInput, key: string): boolean {
  const editedAt = input.manualEditedAt?.get(key);
  if (!editedAt) return false;
  const holdMs = input.holdHours === null ? Infinity : input.holdHours * 3_600_000;
  return Date.parse(input.nowIso) - Date.parse(editedAt) < holdMs;
}

/**
 * What the rules would do to a property's future nights (YR-2, YR-4, YR-5). Pure: the same
 * function is the preview, the suggestion and the run. Nights with nothing left to sell are not
 * touched; a night somebody priced by hand inside the hold, or pinned, is left alone.
 */
export function planRules(input: RuleInput): RulePlan {
  const plan: RulePlan = {
    changes: [],
    relabels: [],
    held: 0,
    stopped: { floor: 0, ceiling: 0, max_change: 0 },
    raised: 0,
    lowered: 0,
    minStayChanged: 0,
    priced: 0,
    upliftMinor: 0,
  };
  for (const cell of input.cells) {
    const key = `${cell.ratePlanId}|${cell.date}`;
    const facts = input.facts.get(key);
    const base = baseOf(cell);
    if (!facts || base.rate === null || cell.values.stopSell) {
      if (cell.basis && !cell.basis.pinned) plan.priced += 1;
      continue;
    }
    if (cell.basis?.pinned) {
      plan.held += 1;
      continue;
    }
    const night = priceNight(
      { rate: base.rate, minStay: base.minStay },
      facts,
      input.rules,
      input.propertyId,
      { rails: input.railsFor(cell.ratePlanId), roundTo: input.roundTo },
    );
    const before = {
      rate: cell.values.rate ?? base.rate,
      ...(cell.values.rates ? { rates: cell.values.rates } : {}),
      minStay: cell.values.minStay ?? 1,
      basis: cell.basis,
    };
    const rateMoves = night.rate !== base.rate;
    const stayMoves = night.minStay !== base.minStay;
    const basis: RuleBasis | null =
      rateMoves || stayMoves
        ? {
            base: {
              ...(rateMoves ? { rate: base.rate } : {}),
              ...(rateMoves && base.rates ? { rates: base.rates } : {}),
              ...(stayMoves ? { minStay: base.minStay } : {}),
            },
            steps: night.steps,
            ...(night.stopped ? { stopped: night.stopped } : {}),
          }
        : null;
    const values: RestrictionValues = {};
    if (night.rate !== before.rate) {
      values.rate = night.rate;
      if (base.rates) values.rates = scaleRates(base.rates, base.rate, night.rate);
    }
    if (night.minStay !== before.minStay) values.minStay = night.minStay;
    const moves = Object.keys(values).length > 0;
    if ((moves || basis) && isHeld(input, key)) {
      plan.held += 1;
      continue;
    }
    if (basis) plan.priced += 1;
    if (night.stopped) plan.stopped[night.stopped] += 1;
    if (!moves) {
      if (basis && !sameBasis(basis, cell.basis))
        plan.relabels.push({ ratePlanId: cell.ratePlanId, date: cell.date, basis });
      continue;
    }
    if (night.rate > before.rate) plan.raised += 1;
    else if (night.rate < before.rate) plan.lowered += 1;
    if (values.minStay !== undefined) plan.minStayChanged += 1;
    plan.upliftMinor += night.rate - before.rate;
    plan.changes.push({
      ratePlanId: cell.ratePlanId,
      date: cell.date,
      values,
      basis,
      before,
      after: { rate: night.rate, minStay: night.minStay },
      baseRate: base.rate,
    });
  }
  return plan;
}

/** One night as a chart or a table draws it: its own price, and the price with the rules. */
export interface CurveNight {
  date: string;
  own: number | null;
  rate: number | null;
  ownMinStay: number;
  minStay: number;
  steps: RuleStep[];
  stopped: RailStop | null;
  /** Why the rules leave the night alone: nothing left to sell, or a price a person chose. */
  kept: "closed" | "manual" | null;
}

/** The nights of one rate plan as the rules would have them, in date order (YR-4). */
export function priceCurve(input: RuleInput, ratePlanId: string): CurveNight[] {
  return input.cells
    .filter((c) => c.ratePlanId === ratePlanId)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((cell): CurveNight => {
      const key = `${cell.ratePlanId}|${cell.date}`;
      const facts = input.facts.get(key);
      const base = baseOf(cell);
      const asIs = (kept: CurveNight["kept"]): CurveNight => ({
        date: cell.date,
        own: base.rate,
        rate: cell.values.rate ?? base.rate,
        ownMinStay: base.minStay,
        minStay: cell.values.minStay ?? 1,
        steps: [],
        stopped: null,
        kept,
      });
      if (!facts || base.rate === null || cell.values.stopSell) return asIs("closed");
      if (cell.basis?.pinned) return asIs("manual");
      const night = priceNight(
        { rate: base.rate, minStay: base.minStay },
        facts,
        input.rules,
        input.propertyId,
        { rails: input.railsFor(ratePlanId), roundTo: input.roundTo },
      );
      const moves = night.rate !== base.rate || night.minStay !== base.minStay;
      if (moves && isHeld(input, key)) return asIs("manual");
      return {
        date: cell.date,
        own: base.rate,
        rate: night.rate,
        ownMinStay: base.minStay,
        minStay: night.minStay,
        steps: moves ? night.steps : [],
        stopped: night.stopped,
        kept: null,
      };
    });
}

/** Prices per number of guests move with the night's price, in proportion. */
export function scaleRates(
  rates: Record<string, number>,
  from: number,
  to: number,
): Record<number, number> {
  if (from <= 0) return rates;
  return Object.fromEntries(
    Object.entries(rates).map(([occ, r]) => [
      occ,
      Number((BigInt(r) * BigInt(to) * 2n + BigInt(from)) / (BigInt(from) * 2n)),
    ]),
  );
}

/** The kill switch (YR-6): every night the rules touched, back to its own price. */
export function restoreCells(cells: readonly RuleCell[]): RuleChange[] {
  const out: RuleChange[] = [];
  for (const c of cells) {
    if (!c.basis || c.basis.pinned) continue;
    const base = baseOf(c);
    const before = {
      rate: c.values.rate ?? base.rate ?? 0,
      ...(c.values.rates ? { rates: c.values.rates } : {}),
      minStay: c.values.minStay ?? 1,
      basis: c.basis,
    };
    const values: RestrictionValues = {};
    if (base.rate !== null && base.rate !== c.values.rate) values.rate = base.rate;
    if (c.basis.base.rates) values.rates = c.basis.base.rates;
    if (base.minStay !== (c.values.minStay ?? 1)) values.minStay = base.minStay;
    out.push({
      ratePlanId: c.ratePlanId,
      date: c.date,
      values,
      basis: null,
      before,
      after: { rate: base.rate ?? before.rate, minStay: base.minStay },
      baseRate: base.rate ?? before.rate,
    });
  }
  return out;
}

// ---- looking back (YR-3) -------------------------------------------------------------------------

export interface SoldNight {
  date: string;
  /** What the guest paid for the night. */
  amountMinor: number;
  /** The property-local day the booking was made. */
  bookedOn: string;
}

export interface RuleSimulation {
  soldNights: number;
  /** Sold nights whose price the rules would have changed. */
  changed: number;
  raisedMinor: number;
  loweredMinor: number;
  emptyNights: number;
  /** Empty nights the rules would have offered for less on their last day, and by how much. */
  emptyOffered: number;
  emptyAverageCutBps: number;
}

/**
 * What the rules would have changed on nights that already happened. Sold nights are priced with
 * what was known the day they were booked; the difference assumes the same guests would have
 * booked, which the screen says next to the number. Nobody can know who would have come for less,
 * so empty nights are counted, not priced.
 */
export function simulateRules(input: {
  propertyId: string;
  rules: readonly PricingRule[];
  sold: readonly SoldNight[];
  /** Rooms on sale per past night. */
  sellable: ReadonlyMap<string, number>;
  rails: PricingGuardRails;
  roundTo: number;
}): RuleSimulation {
  const bookedBy = new Map<string, string[]>();
  for (const s of input.sold) bookedBy.set(s.date, [...(bookedBy.get(s.date) ?? []), s.bookedOn]);
  const known = (date: string, day: string, strict: boolean): number =>
    (bookedBy.get(date) ?? []).filter((d) => (strict ? d < day : d <= day)).length;
  const facts = (date: string, day: string, strict: boolean): NightFacts => {
    const at = LocalDate.parse(date);
    let sellable = 0;
    let booked = 0;
    for (let i = -7; i <= 7; i++) {
      const d = at.plusDays(i).toString();
      const n = input.sellable.get(d);
      if (n === undefined) continue;
      sellable += n;
      booked += Math.min(n, known(d, day, strict));
    }
    const night = pct(known(date, day, strict), input.sellable.get(date) ?? 0);
    return {
      date,
      daysAhead: Math.max(0, LocalDate.parse(day).daysUntil(at)),
      occupancyPct: { night, around: pct(booked, sellable), city: night },
      gap: null,
    };
  };
  const out: RuleSimulation = {
    soldNights: input.sold.length,
    changed: 0,
    raisedMinor: 0,
    loweredMinor: 0,
    emptyNights: 0,
    emptyOffered: 0,
    emptyAverageCutBps: 0,
  };
  const opts = { rails: input.rails, roundTo: input.roundTo };
  for (const s of input.sold) {
    if (s.amountMinor <= 0) continue;
    const n = priceNight(
      { rate: s.amountMinor, minStay: 1 },
      facts(s.date, s.bookedOn, true),
      input.rules,
      input.propertyId,
      opts,
    );
    if (n.rate === s.amountMinor) continue;
    out.changed += 1;
    if (n.rate > s.amountMinor) out.raisedMinor += n.rate - s.amountMinor;
    else out.loweredMinor += s.amountMinor - n.rate;
  }
  let cut = 0;
  for (const [date, rooms] of input.sellable) {
    const empty = rooms - (bookedBy.get(date)?.length ?? 0);
    if (empty <= 0) continue;
    out.emptyNights += empty;
    const n = priceNight(
      { rate: 1_000_000, minStay: 1 },
      facts(date, date, false),
      input.rules,
      input.propertyId,
      { rails: { maxChangeBps: input.rails.maxChangeBps ?? null }, roundTo: 1 },
    );
    if (n.rate < 1_000_000) {
      out.emptyOffered += empty;
      cut += Math.round((1_000_000 - n.rate) / 100) * empty;
    }
  }
  if (out.emptyOffered > 0) out.emptyAverageCutBps = Math.round(cut / out.emptyOffered);
  return out;
}

// ---- reading and checking a rule -------------------------------------------------------------------

export type RuleProblem =
  "name" | "dates" | "days" | "lead_time" | "occupancy" | "gap" | "adjust" | "min_stay" | "nothing";

const isDate = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  try {
    LocalDate.parse(v);
    return true;
  } catch {
    return false;
  }
};
const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function spanOk(s: DateSpan): boolean {
  return isDate(s.from) && isDate(s.to) && (s.yearly || s.from <= s.to);
}

/** Everything wrong with a rule, so a form or an API can say it before saving. */
export function ruleProblems(
  rule: Pick<PricingRule, "name" | "condition" | "action">,
): RuleProblem[] {
  const out: RuleProblem[] = [];
  const { condition: c, action: a } = rule;
  if (rule.name.trim() === "" || rule.name.length > 80) out.push("name");
  if (c.kind !== "dates" && c.during && !spanOk(c.during)) out.push("dates");
  switch (c.kind) {
    case "dates":
      if (!spanOk(c)) out.push("dates");
      break;
    case "weekday":
      if (c.days.length === 0 || c.days.some((d) => !WEEKDAYS.includes(d))) out.push("days");
      break;
    case "lead_time":
      if (
        (c.minDays === null && c.maxDays === null) ||
        (c.minDays !== null && !whole(c.minDays, 0, MAX_DAYS)) ||
        (c.maxDays !== null && !whole(c.maxDays, 0, MAX_DAYS)) ||
        (c.minDays !== null && c.maxDays !== null && c.minDays > c.maxDays)
      )
        out.push("lead_time");
      break;
    case "occupancy":
      if (
        !OCCUPANCY_MEASURES.includes(c.measure) ||
        (c.minPct === null && c.maxPct === null) ||
        (c.minPct !== null && !whole(c.minPct, 0, 100)) ||
        (c.maxPct !== null && !whole(c.maxPct, 0, 100)) ||
        (c.minPct !== null && c.maxPct !== null && c.minPct > c.maxPct) ||
        (c.withinDays !== null && !whole(c.withinDays, 0, MAX_DAYS))
      )
        out.push("occupancy");
      break;
    case "gap":
      if (!whole(c.maxNights, 1, 30)) out.push("gap");
      break;
  }
  if (!whole(a.adjustBps, -MAX_RULE_CUT_BPS, MAX_RULE_RAISE_BPS)) out.push("adjust");
  if (a.minStay && !whole(a.minStay.nights, 1, MAX_NIGHTS)) out.push("min_stay");
  if (a.adjustBps === 0 && !a.minStay && c.kind !== "gap") out.push("nothing");
  return out;
}

/** Ready-made rules, the ones hosts ask for first (research 2026-12 §2). */
export const RULE_TEMPLATES = [
  "weekend",
  "last_minute",
  "filling_up",
  "quiet",
  "season",
  "gap",
  "far_ahead",
] as const;
export type RuleTemplate = (typeof RULE_TEMPLATES)[number];

export function ruleTemplate(
  key: RuleTemplate,
  today: string,
): Pick<PricingRule, "condition" | "action"> {
  const year = today.slice(0, 4);
  switch (key) {
    case "weekend":
      return {
        condition: { kind: "weekday", days: ["fr", "sa"] },
        action: { adjustBps: 1200, minStay: null },
      };
    case "last_minute":
      return {
        condition: { kind: "lead_time", minDays: null, maxDays: 5 },
        action: { adjustBps: -1500, minStay: { op: "downTo", nights: 1 } },
      };
    case "filling_up":
      return {
        condition: {
          kind: "occupancy",
          measure: "around",
          minPct: 75,
          maxPct: null,
          withinDays: 60,
        },
        action: { adjustBps: 1000, minStay: null },
      };
    case "quiet":
      return {
        condition: {
          kind: "occupancy",
          measure: "around",
          minPct: null,
          maxPct: 30,
          withinDays: 21,
        },
        action: { adjustBps: -1000, minStay: null },
      };
    case "season":
      return {
        condition: { kind: "dates", from: `${year}-06-15`, to: `${year}-09-15`, yearly: true },
        action: { adjustBps: 2500, minStay: { op: "atLeast", nights: 3 } },
      };
    case "gap":
      return {
        condition: { kind: "gap", maxNights: 3 },
        action: { adjustBps: -500, minStay: null },
      };
    case "far_ahead":
      return {
        condition: { kind: "lead_time", minDays: 120, maxDays: null },
        action: { adjustBps: 800, minStay: null },
      };
  }
}
