import type { RateCell, RestrictionValues } from "../inventory/index.js";

/**
 * Opportunities (spec 11 §11.8): what is worth fixing today, with the money each thing is
 * worth at the prices already in the calendar, and one button that does it.
 *
 * An alert says that a number crossed a line. An opportunity names the nights, says what
 * they ask, and can put them right. Nothing here is a forecast: a value is a sum of asking
 * prices, a balance, or a difference between two of the account's own figures.
 *
 * Persona: the `revenue_manager` and `portfolio_manager` of spec 02, and the owner-operator
 * who has ten minutes in the morning.
 */

export const OPPORTUNITY_KINDS = [
  "blocked_nights",
  "closed_nights",
  "smart_prices",
  "behind_others",
  "balance_due",
  "no_price",
  "reviews",
  "missing_channel",
  "no_guide",
] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

/** How the page groups them. */
export const OPPORTUNITY_GROUPS = ["nights", "prices", "money", "listing"] as const;
export type OpportunityGroup = (typeof OPPORTUNITY_GROUPS)[number];
export const GROUP_OF: Readonly<Record<OpportunityKind, OpportunityGroup>> = {
  blocked_nights: "nights",
  closed_nights: "nights",
  no_price: "nights",
  smart_prices: "prices",
  behind_others: "prices",
  balance_due: "money",
  reviews: "listing",
  missing_channel: "listing",
  no_guide: "listing",
};

export interface ListingRef {
  propertyId: string;
  /** What the manager calls it: the property, or "Baixa Rooms · Double Room". */
  listing: string;
  currency: string;
}

/** One rate plan's price and rules for one night, as the calendar holds them. */
export interface PlanNight {
  date: string;
  values: RestrictionValues;
}

/** Open nights of a one-room listing with a booking, a block or today on both sides. */
export interface OpenRun extends ListingRef {
  roomTypeId: string;
  plans: Array<{ ratePlanId: string; nights: PlanNight[] }>;
}

/** Nights in a row that have a free room and are closed for sale on every plan. */
export interface ClosedRange extends ListingRef {
  roomTypeId: string;
  ratePlanIds: string[];
  from: string;
  to: string;
  nights: number;
  /** What those nights ask in total; null when they have no price either. */
  askingMinor: number | null;
}

export interface OpportunityFacts {
  /** The portfolio's date. */
  today: string;
  runs: readonly OpenRun[];
  closed: readonly ClosedRange[];
  unpriced: ReadonlyArray<ListingRef & { roomTypeId: string; nights: number; from: string }>;
  /** The next `PACE_DAYS` nights of every live property. */
  occupancy: ReadonlyArray<
    ListingRef & {
      booked: number;
      open: number;
      /** Average asking price of the open nights. */
      openAverageMinor: number | null;
      ratePlanIds: string[];
      /** Smart pricing already reacts to slow nights here. */
      smartPricing: boolean;
    }
  >;
  smart: ReadonlyArray<
    ListingRef & {
      ratePlanId: string;
      nights: number;
      /** The next open nights: how many, and the average price now and with the rules. */
      openNights: number;
      nowAverageMinor: number | null;
      rulesAverageMinor: number | null;
    }
  >;
  due: ReadonlyArray<ListingRef & { bookingId: string; arrival: string; dueMinor: number }>;
  reviews: ReadonlyArray<ListingRef & { waiting: number; lowest: number; closesOn: string | null }>;
  /** Bookings of the last year per property and channel, and where each property is connected. */
  channels: ReadonlyArray<
    ListingRef & { connected: string[]; bookings: Readonly<Record<string, number>> }
  >;
  /** Listings without a published guest guide. */
  noGuide: readonly ListingRef[];
}

/** What the button does. A `link` only opens the place where a person decides. */
export type OpportunityFix =
  | { type: "cells"; cells: RateCell[] }
  | { type: "smart_prices"; ratePlanId: string }
  | { type: "discount"; ratePlanIds: string[]; from: string; to: string; offBps: number }
  | { type: "link"; href: string };

export type OpportunityValue =
  /** What the nights ask at today's prices. */
  | "asking"
  /** The next nights ask this much more with the smart prices. */
  | "increase"
  /** Room nights fewer than the account's other listings, at this listing's own price. */
  | "behind"
  /** Money guests still owe. */
  | "due";

export interface Opportunity {
  /** Stable for as long as it is the same thing, so "not now" sticks. */
  key: string;
  kind: OpportunityKind;
  group: OpportunityGroup;
  propertyId: string;
  listing: string;
  currency: string;
  valueMinor: number | null;
  value: OpportunityValue | null;
  /** The numbers for a sentence in the reader's language. */
  detail: Record<string, string | number>;
  /** The night, arrival or closing date it is about; sooner comes first. */
  by: string | null;
  fix: OpportunityFix;
  /** Room nights nobody could have booked before the fix: what "sold since" may count. */
  frees: { roomTypeId: string; dates: string[] } | null;
}

/** One listing's part of a card: "Lagos Cliff Villa: 8 nights in 5 gaps". */
export interface OpportunityLine extends ListingRef {
  valueMinor: number | null;
  by: string | null;
  items: Opportunity[];
}

/**
 * What the page shows: every opportunity of one kind together, because opening 22 nights at
 * six listings is one decision and one button, not 22.
 */
export interface OpportunityCard {
  kind: OpportunityKind;
  group: OpportunityGroup;
  value: OpportunityValue | null;
  /** One total for each currency; amounts are never added across currencies. */
  totals: Array<{ currency: string; valueMinor: number }>;
  by: string | null;
  /** Whether a button can do all of it, or each line leads to a page where a person decides. */
  fixable: boolean;
  lines: OpportunityLine[];
}
