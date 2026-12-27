import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import {
  PRICING_GOALS,
  PRICING_MODES,
  SMART_ROUNDINGS,
  type PricingEvent,
  type PricingGoal,
  type PricingLevers,
  type SmartPricingSettings,
  type SmartRounding,
} from "./types.js";

/** 100 %: the price is the base price. */
export const NEUTRAL_BPS = 10_000;
/** A month or weekday outside 20 % to 500 % of the base is a typo, not a season. */
export const MIN_SHAPE_BPS = 2_000;
export const MAX_SHAPE_BPS = 50_000;
export const MAX_OFF_BPS = 9_000;
export const MAX_ADD_BPS = 40_000;
export const MAX_EVENTS = 60;

/**
 * What each goal fills in. The numbers are starting points in the range the established
 * pricing tools use (docs/research/2026-12-competitor-landscape.md); the manager can change
 * every one of them, and the page always shows the number in use.
 */
export const GOAL_LEVERS: Readonly<Record<PricingGoal, PricingLevers>> = {
  fill: {
    lastMinute: { offBps: 3_500, days: 21 },
    farOut: { addBps: 0, afterDays: 180 },
    gap: { offBps: 2_500, maxNights: 3, fitMinStay: true },
    demand: { upBps: 1_500, downBps: 2_000 },
  },
  balanced: {
    lastMinute: { offBps: 2_500, days: 14 },
    farOut: { addBps: 500, afterDays: 180 },
    gap: { offBps: 1_500, maxNights: 2, fitMinStay: true },
    demand: { upBps: 2_500, downBps: 1_200 },
  },
  rate: {
    lastMinute: { offBps: 1_000, days: 7 },
    farOut: { addBps: 1_000, afterDays: 120 },
    gap: { offBps: 1_000, maxNights: 2, fitMinStay: true },
    demand: { upBps: 3_500, downBps: 500 },
  },
};

/** Which goal these numbers are, or null once the manager has changed one by hand. */
export function goalOf(levers: PricingLevers): PricingGoal | null {
  const pick = (l: PricingLevers) =>
    JSON.stringify([
      l.lastMinute.offBps,
      l.lastMinute.days,
      l.farOut.addBps,
      l.farOut.afterDays,
      l.gap.offBps,
      l.gap.maxNights,
      l.gap.fitMinStay,
      l.demand.upBps,
      l.demand.downBps,
    ]);
  const mine = pick(levers);
  return PRICING_GOALS.find((g) => pick(GOAL_LEVERS[g]) === mine) ?? null;
}

/** Year shapes to start from when there is no history to learn one from. January first. */
export const YEAR_SHAPES = {
  flat: [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100],
  beach: [70, 70, 80, 90, 100, 120, 145, 150, 115, 90, 75, 80],
  city: [80, 80, 95, 110, 115, 115, 110, 105, 115, 110, 85, 95],
  ski: [140, 145, 125, 90, 70, 75, 85, 90, 75, 75, 90, 135],
} as const satisfies Readonly<Record<string, readonly number[]>>;
export type YearShape = keyof typeof YEAR_SHAPES;

/** A year shape in basis points; south of the equator the same year starts in July. */
export function yearShape(shape: YearShape, southern = false): number[] {
  const months: readonly number[] = YEAR_SHAPES[shape];
  return months.map((_, i) => months[(i + (southern ? 6 : 0)) % 12]! * 100);
}

/** Friday and Saturday nights carry a little more until the bookings say otherwise. */
export const DEFAULT_WEEKDAY_BPS: readonly number[] = [
  10_000, 10_000, 10_000, 10_000, 11_000, 11_000, 10_000,
];

export const DEFAULT_SMART_PRICING: SmartPricingSettings = {
  mode: "off",
  baseMinor: null,
  minMinor: null,
  maxMinor: null,
  monthBps: yearShape("flat"),
  weekdayBps: [...DEFAULT_WEEKDAY_BPS],
  events: [],
  shortStay: { withinDays: 0, nights: 1 },
  rounding: "unit",
  ...GOAL_LEVERS.balanced,
};

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const int = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
const price = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
const shape = (v: unknown, length: number, fallback: readonly number[]): number[] =>
  Array.isArray(v) && v.length === length
    ? v.map((x, i) => int(x, MIN_SHAPE_BPS, MAX_SHAPE_BPS, fallback[i]!))
    : [...fallback];

function parseEvent(raw: unknown): PricingEvent | null {
  const o = obj(raw);
  const event: PricingEvent = {
    name: typeof o.name === "string" ? o.name.trim().slice(0, 80) : "",
    from: typeof o.from === "string" ? o.from : "",
    to: typeof o.to === "string" ? o.to : "",
    bps: int(o.bps, -MAX_OFF_BPS, MAX_ADD_BPS, 0),
    minStay: o.minStay === null || o.minStay === undefined ? null : int(o.minStay, 1, 60, 1),
  };
  return validateEvent(event).length === 0 ? event : null;
}

/**
 * Read stored settings defensively: whatever is missing or out of range falls back to the
 * default, so an old or hand-edited row can never produce a negative or absurd price.
 */
export function parseSmartPricing(raw: unknown): SmartPricingSettings {
  const o = obj(raw);
  const D = DEFAULT_SMART_PRICING;
  const lastMinute = obj(o.lastMinute);
  const farOut = obj(o.farOut);
  const gap = obj(o.gap);
  const demand = obj(o.demand);
  const shortStay = obj(o.shortStay);
  return {
    mode: PRICING_MODES.find((m) => m === o.mode) ?? D.mode,
    baseMinor: price(o.baseMinor),
    minMinor: price(o.minMinor),
    maxMinor: price(o.maxMinor),
    monthBps: shape(o.monthBps, 12, D.monthBps),
    weekdayBps: shape(o.weekdayBps, 7, D.weekdayBps),
    events: (Array.isArray(o.events) ? o.events : [])
      .slice(0, MAX_EVENTS)
      .map(parseEvent)
      .filter((e): e is PricingEvent => e !== null),
    lastMinute: {
      offBps: int(lastMinute.offBps, 0, MAX_OFF_BPS, D.lastMinute.offBps),
      days: int(lastMinute.days, 1, 180, D.lastMinute.days),
    },
    farOut: {
      addBps: int(farOut.addBps, 0, MAX_ADD_BPS, D.farOut.addBps),
      afterDays: int(farOut.afterDays, 1, 730, D.farOut.afterDays),
    },
    gap: {
      offBps: int(gap.offBps, 0, MAX_OFF_BPS, D.gap.offBps),
      maxNights: int(gap.maxNights, 0, 14, D.gap.maxNights),
      fitMinStay: typeof gap.fitMinStay === "boolean" ? gap.fitMinStay : D.gap.fitMinStay,
    },
    demand: {
      upBps: int(demand.upBps, 0, MAX_ADD_BPS, D.demand.upBps),
      downBps: int(demand.downBps, 0, MAX_OFF_BPS, D.demand.downBps),
    },
    shortStay: {
      withinDays: int(shortStay.withinDays, 0, 90, D.shortStay.withinDays),
      nights: int(shortStay.nights, 1, 30, D.shortStay.nights),
    },
    rounding: SMART_ROUNDINGS.find((r) => r === o.rounding) ?? D.rounding,
  };
}

export type SettingsProblem =
  "base_missing" | "min_missing" | "max_missing" | "min_above_base" | "max_below_base";

/** What stops these settings from producing prices; empty when they can. */
export function settingsProblems(s: SmartPricingSettings): SettingsProblem[] {
  const out: SettingsProblem[] = [];
  if (s.baseMinor === null) out.push("base_missing");
  if (s.minMinor === null) out.push("min_missing");
  if (s.maxMinor === null) out.push("max_missing");
  if (s.baseMinor !== null && s.minMinor !== null && s.minMinor > s.baseMinor)
    out.push("min_above_base");
  if (s.baseMinor !== null && s.maxMinor !== null && s.maxMinor < s.baseMinor)
    out.push("max_below_base");
  return out;
}

export type EventProblem = "name" | "dates" | "order" | "long" | "change";

const isNight = (iso: string): boolean => {
  try {
    return LocalDate.parse(iso).toString() === iso;
  } catch {
    return false;
  }
};

/** What is wrong with an event, by field; empty when it can be saved. */
export function validateEvent(e: PricingEvent): EventProblem[] {
  const out: EventProblem[] = [];
  if (e.name.trim() === "") out.push("name");
  if (!isNight(e.from) || !isNight(e.to)) return [...out, "dates"];
  const from = LocalDate.parse(e.from);
  const to = LocalDate.parse(e.to);
  if (to.isBefore(from)) out.push("order");
  else if (from.daysUntil(to) > 120) out.push("long");
  if (e.bps === 0 && e.minStay === null) out.push("change");
  return out;
}

/** Round to the way this listing writes its prices. Never rounds to nothing. */
export function roundPrice(minor: number, currency: string, rounding: SmartRounding): number {
  const one = 10 ** Money.exponent(currency);
  const nearest = (step: number): number => Math.floor((2 * minor + step) / (2 * step)) * step;
  switch (rounding) {
    case "none":
      return minor;
    case "unit":
      return Math.max(one, nearest(one));
    case "five":
      return Math.max(5 * one, nearest(5 * one));
    case "nine":
      // the nearest whole price ending in 9; halfway goes up (144 → 149, 143 → 139)
      return Math.max(9 * one, (Math.floor((minor + 6 * one) / (10 * one)) * 10 - 1) * one);
  }
}
