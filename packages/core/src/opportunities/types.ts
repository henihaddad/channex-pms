import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import type { OtaChannel } from "../pricing/defaults.js";

/** One night to write, and the version it had when somebody looked: changed since, it is left alone (CAL-5). */
export type NightChange = RateCell & { expectedVersion: number };

/**
 * Opportunities (spec 11 §11.8): free nights nobody can book, guests who could stay on and channels
 * that would sell, found in the organization's own calendar and bookings. What a night costs is
 * smart pricing's question (spec 06 §6.5c), and what waits for an answer today stands on Today
 * (TOD-4): neither is asked twice here. Each one says what it saw, what it is worth at most and,
 * where a press can do it, exactly what that press writes.
 *
 * Personas: the owner-operator with an hour a week for this, and the `property_manager` and
 * `revenue_manager` of spec 02 who look after more listings than they can read night by night.
 */
export const OPPORTUNITY_KINDS = [
  "gap",
  "late_stay",
  "closed",
  "extend",
  "channel_missing",
] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

/**
 * Kinds about free nights. A press does them: it changes stay rules, never a price, and an undo
 * takes them back. A night of a room type is in one of them at most, so their amounts add up.
 */
export const NIGHT_KINDS = ["gap", "late_stay", "closed"] as const;
export type NightKind = (typeof NIGHT_KINDS)[number];
export const isNightKind = (kind: OpportunityKind): kind is NightKind =>
  (NIGHT_KINDS as readonly OpportunityKind[]).includes(kind);

export type OpportunityFacts =
  /** Free nights between two stays, fewer than the minimum stay: nobody can book them. */
  | { kind: "gap"; length: number; minStay: number }
  /** Nights within reach of guests who book late and stay shorter than the minimum. */
  | { kind: "late_stay"; usual: number; minStay: number }
  /** Nights somebody closed by hand, with no note saying why. */
  | { kind: "closed" }
  /** A guest leaves and the nights after are free. */
  | { kind: "extend"; bookingId: string; arrival: string; departure: string }
  /** A channel the organization's other listings earn on, and how many of them do. */
  | { kind: "channel_missing"; channel: OtaChannel; earners: number };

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
   * At most: what the free rooms cost over those nights; per month for a channel. Never a forecast,
   * which is what `chancePct` is for.
   */
  amountMinor: number;
  /** Of nights still free this close, how many the organization went on to sell, in percent. */
  chancePct: number | null;
  facts: OpportunityFacts;
  /** What one press writes. Empty when the way to do it is another one. */
  changes: NightChange[];
}

/** One night of one base rate plan. */
export interface PlanNight {
  values: RestrictionValues;
  /** Counts up with every change (CAL-5). */
  version: number;
  /** A person set the price, so smart pricing leaves the whole night alone (YR-5). */
  byHand: boolean;
  /** Why it is closed is known: somebody wrote a note, or the listing came to us that way. */
  explained: boolean;
}

export interface PlanNights {
  ratePlanId: string;
  /** Smart pricing accepts any stay that fits a gap of up to this many nights; 0 when it does not. */
  gapsUpTo: number;
  nights: ReadonlyArray<PlanNight | null>;
}

/** A room type's coming nights. Position 0 is today, by the calendar of the place. */
export interface RoomNights {
  propertyId: string;
  roomTypeId: string;
  currency: string;
  dates: readonly string[];
  /** Rooms nobody is in, by date. */
  free: readonly number[];
  /** Of those, the ones guests can have, now or once the night opens (spec 06 §6.4). */
  left: readonly number[];
  /** Nights from this position on open later: the booking window has not reached them. */
  opensLater: number;
  /** Nights that stay free between two stays, to prepare the place. */
  prepares: number;
  /** Base rate plans, the main one first. */
  plans: readonly PlanNights[];
}

/** What the organization's own past says. */
export interface NightEvidence {
  /** `stillSells` of the last half year. */
  chance: (daysAhead: number) => number | null;
  /** How long guests who book in the last days stay, or null when there are too few of them. */
  lateStay: number | null;
  /** A person already said yes or no to this kind on this night. */
  decided: (kind: NightKind, index: number) => boolean;
}
