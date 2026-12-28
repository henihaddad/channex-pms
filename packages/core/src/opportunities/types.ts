import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import type { ChannelKey } from "../pricing/defaults.js";

/**
 * Opportunities (spec 11 §11.8): what is worth doing next, found in the organization's own
 * bookings, prices and channels. Each one says what it saw, what it is worth at most and, where a
 * press can do it, exactly what that press writes. Nothing here guesses at a market it cannot see.
 *
 * Personas: the owner-operator with an hour a week for revenue, and the `property_manager` and
 * `revenue_manager` of spec 02 who look after more listings than they can read night by night.
 */
export const OPPORTUNITY_KINDS = [
  "gap",
  "late_stay",
  "closed",
  "soon",
  "low_price",
  "busy",
  "weekend",
  "extend",
  "rules",
  "channel_off",
  "channel_missing",
  "unpaid",
] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

/** Kinds a press can do: it writes prices or restrictions, and an undo takes them back. */
export const ONE_PRESS_KINDS = ["gap", "late_stay", "closed", "soon", "low_price", "busy"] as const;

/** Kinds about free nights. A night is in one of them at most, so their amounts add up. */
export const NIGHT_KINDS = ONE_PRESS_KINDS;
export type NightKind = (typeof NIGHT_KINDS)[number];

export type OpportunityFacts =
  /** Free nights between two stays, fewer than the minimum stay: nobody can book them. */
  | { kind: "gap"; length: number; minStay: number }
  /** Nights within reach of late bookers who stay shorter than the minimum. */
  | { kind: "late_stay"; usual: number; minStay: number }
  /** Nights somebody closed by hand, with no note saying why. */
  | { kind: "closed" }
  /** Free nights in the coming week at their full price; the averages are per night. */
  | { kind: "soon"; cutBps: number; averageMinor: number; newMinor: number }
  /** Nights well under what the same weeks sold for last year. */
  | { kind: "low_price"; averageMinor: number; newMinor: number; lastYearMinor: number }
  /** The last free nights when nearly everything around them is sold, at their usual price. */
  | {
      kind: "busy";
      bookedPct: number;
      around: "city" | "property";
      raiseBps: number;
      averageMinor: number;
      newMinor: number;
    }
  /** Weekends that fill first and cost what a weekday costs. */
  | { kind: "weekend"; weekendPct: number; weekdayPct: number; raiseBps: number }
  /** A guest leaves and the nights after are free. */
  | {
      kind: "extend";
      bookingId: string;
      threadId: string | null;
      arrival: string;
      departure: string;
    }
  /** Changes the price rules propose and nobody has looked at (spec 06 §6.5). */
  | { kind: "rules"; changes: number }
  /** A channel this listing earned on is switched off or broken. */
  | { kind: "channel_off"; channel: ChannelKey; connectionId: string }
  /** A channel the organization's other listings earn on. */
  | { kind: "channel_missing"; channel: ChannelKey }
  /** A guest who is about to arrive, or is in, owes money. */
  | { kind: "unpaid"; bookingId: string; arrival: string };

export interface Opportunity {
  kind: OpportunityKind;
  /** The same thing has the same key tomorrow: what a "not now" refers to. */
  key: string;
  propertyId: string;
  roomTypeId: string | null;
  currency: string;
  /** The nights it is about, oldest first; empty when it is not about nights. */
  nights: string[];
  /**
   * At most: what the free rooms cost over those nights, or the difference the change makes. Per
   * month for a channel. Never a forecast, which is what `chancePct` is for.
   */
  amountMinor: number;
  /** Of nights still free this close, how many the organization went on to sell, in percent. */
  chancePct: number | null;
  facts: OpportunityFacts;
  /** What one press writes. Empty when the way to do it is on another screen. */
  changes: RateCell[];
}

/** One night of one base rate plan. */
export interface PlanNight {
  values: RestrictionValues;
  /** The price is a decision already: kept by hand (YR-5), or set by the price rules. */
  settled: boolean;
  /** Somebody wrote why: a private note. */
  noted: boolean;
}

/** A room type's coming nights. Position 0 is today, by the property's own calendar. */
export interface RoomNights {
  propertyId: string;
  roomTypeId: string;
  currency: string;
  /** Prices move in steps of this (the property's rounding), minor units. */
  roundTo: number;
  dates: readonly string[];
  /** Rooms left on each date: 0 is sold or blocked. */
  available: readonly number[];
  /** Base rate plans, the main one first. */
  plans: ReadonlyArray<{
    ratePlanId: string;
    floorMinor: number | null;
    ceilingMinor: number | null;
    nights: ReadonlyArray<PlanNight | null>;
  }>;
}

/** What the organization's own past says. */
export interface NightEvidence {
  /** `stillSells` of the last half year. */
  chance: (daysAhead: number) => number | null;
  /** How long guests who book in the last days stay, or null when there are too few of them. */
  lateStay: number | null;
  /** What the same nights sold for a year ago, by position, or null without enough sales. */
  lastYear: (index: number) => number | null;
  /** Booked share around a night, in percent, and how wide the look was; null when too small. */
  crowd: (index: number) => { bookedPct: number; around: "city" | "property" } | null;
  /** A person already said yes or no to this kind on this night. */
  decided: (kind: NightKind, index: number) => boolean;
  /** What the listing's price rules look after already (spec 06 §6.5): no second opinion. */
  rules: RuleCover;
}

export interface RuleCover {
  handled: ReadonlySet<OpportunityKind>;
  /** The gap rule accepts any stay that fits a gap of up to this many nights; 0 without one. */
  gapsUpTo: number;
}
