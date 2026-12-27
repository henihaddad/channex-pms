/**
 * Smart pricing (spec 06 §6.5): a price for every open night, worked out from numbers the
 * manager can see, with the working shown.
 *
 * It is arithmetic, not a model. Each night starts at the base price and passes through a
 * short list of steps (month, weekday, event, demand, lead time, gap). Every step records
 * what it added or took off, so the calendar can answer "why €142?" with a sum that adds up.
 *
 * It uses this account's own bookings and calendar. It has no market data and never claims
 * to: an engine that does (PriceLabs, Wheelhouse) comes in through the rate import (§6.5b).
 *
 * Persona: the `revenue_manager` of spec 02, and the owner-operator who prices by hand.
 */

export const PRICING_MODES = ["off", "suggest", "automatic"] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

/** What the manager wants more of. A goal only fills in the numbers below; they stay visible. */
export const PRICING_GOALS = ["fill", "balanced", "rate"] as const;
export type PricingGoal = (typeof PRICING_GOALS)[number];

/** `nine` ends a price in 9 (€149), the way many hosts already write them. */
export const SMART_ROUNDINGS = ["none", "unit", "five", "nine"] as const;
export type SmartRounding = (typeof SMART_ROUNDINGS)[number];

/** Named nights the manager wants dearer (or cheaper) than the rest: a festival, a long weekend. */
export interface PricingEvent {
  name: string;
  /** First and last night, both included. */
  from: string;
  to: string;
  /** Basis points on top of the price (3000 = +30 %, −1000 = −10 %). */
  bps: number;
  /** Shortest stay to accept over these nights. */
  minStay: number | null;
}

/** The numbers a goal fills in. */
export interface PricingLevers {
  /** Nights about to go empty come down gradually: the full amount on the day itself. */
  lastMinute: { offBps: number; days: number };
  /** Nights far away hold a little extra: nobody needs to sell them yet. */
  farOut: { addBps: number; afterDays: number };
  /** A short hole between two bookings. */
  gap: { offBps: number; maxNights: number; fitMinStay: boolean };
  /** How far ahead or behind the usual booking pace may move a price. */
  demand: { upBps: number; downBps: number };
}

export interface SmartPricingSettings extends PricingLevers {
  mode: PricingMode;
  baseMinor: number | null;
  minMinor: number | null;
  maxMinor: number | null;
  /** January first; 10 000 is "the base price". */
  monthBps: number[];
  /** Monday first; 10 000 is "the base price". */
  weekdayBps: number[];
  events: PricingEvent[];
  /** Close to arrival, accept shorter stays than usual. `withinDays: 0` leaves stays alone. */
  shortStay: { withinDays: number; nights: number };
  rounding: SmartRounding;
}

/** One night of one room type, as the calendar knows it. */
export interface NightState {
  date: string;
  /** Rooms that could be sold: rooms minus blocks. */
  sellable: number;
  booked: number;
  /** Stop-sold on this rate plan. */
  closed?: boolean;
  /** The price in the calendar now, minor units. */
  rateMinor?: number;
  minStay?: number;
  /** The minimum stay before this engine shortened it; null when it never did. */
  usualMinStay?: number | null;
}

export type NightStatus = "open" | "booked" | "blocked" | "closed";

export const FACTOR_KEYS = [
  "base",
  "month",
  "weekday",
  "event",
  "demand",
  "far_out",
  "last_minute",
  "gap",
  "rounding",
  "floor",
  "ceiling",
] as const;
export type FactorKey = (typeof FACTOR_KEYS)[number];

/** One step of the sum. The amounts of all steps add up to the price, always. */
export interface PriceFactor {
  key: FactorKey;
  /** Basis points of the price so far; 0 for the base, the rounding and the limits. */
  bps: number;
  amountMinor: number;
  /** The numbers behind the step, for a sentence written in the reader's language. */
  detail: Record<string, string | number>;
  /** A larger discount was used instead, so this one was not taken off as well. */
  skipped?: true;
}

export type MinStayReason = "gap" | "short_stay" | "event" | "usual";

export interface PricedNight {
  date: string;
  status: NightStatus;
  priceMinor: number;
  /** What the calendar should ask for as a minimum stay; null when it is right already. */
  minStay: number | null;
  minStayReason: MinStayReason | null;
  factors: PriceFactor[];
}

/** Share of rooms booked at least this many days ahead, measured on past nights. */
export interface PacePoint {
  lead: number;
  bookedBps: number;
}
export interface PaceHistory {
  /** Past room nights behind the curve. */
  nights: number;
  points: PacePoint[];
}

export interface DemandSignal {
  sellable: number;
  booked: number;
  actualBps: number;
  expectedBps: number;
}

export interface PricingContext {
  /** The property's own date. */
  today: string;
  currency: string;
  /** Null when there is too little history to say what "usual" is. */
  pace: PaceHistory | null;
  /** The account's other rooms in the same city, by night. */
  nearby?: ReadonlyMap<string, { sellable: number; booked: number }>;
}
