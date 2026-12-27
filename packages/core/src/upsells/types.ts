import type { TaxRules } from "../booking-engine/types.js";

/**
 * What a guest can add to a stay they already booked (spec 10 §10.5a): arriving earlier,
 * leaving later, staying longer. An offer is made only when it can be kept: from the time the
 * other guests leave, the time the clean takes, and the nights that are really free. When it
 * cannot be made, the reason comes with it, so the guest reads why instead of asking.
 *
 * Personas: the owner-operator who answers "can we come earlier?" ten times a week, and
 * `guest_relations` (spec 02 §2.2).
 */
export const STAY_OFFER_KINDS = ["early_check_in", "late_check_out", "extra_night"] as const;
export type StayOfferKind = (typeof STAY_OFFER_KINDS)[number];
export type TimeOfferKind = Exclude<StayOfferKind, "extra_night">;

/** `ask`: the guest asks and the host says yes or no. `instant`: confirmed at once. */
export const OFFER_MODES = ["off", "ask", "instant"] as const;
export type OfferMode = (typeof OFFER_MODES)[number];

/** What an hour costs: a share of the stay's average night, or a sum in one currency. */
export type HourPrice =
  { kind: "share"; bps: number } | { kind: "amount"; minor: number; currency: string };

export interface TimeOfferRule {
  mode: OfferMode;
  /** The earliest check-in, or the latest check-out, `HH:MM`. */
  limit: string;
  price: HourPrice;
  /** Days before the arrival (or the departure) from which the guest sees it. */
  opensDays: number;
}

export interface NightOfferRule {
  mode: OfferMode;
  /** Off the price of the night, basis points. */
  discountBps: number;
  /** At most this many nights in one go. */
  maxNights: number;
  opensDays: number;
}

export interface StayOfferSettings {
  early: TimeOfferRule;
  late: TimeOfferRule;
  night: NightOfferRule;
  /** From one guest's check-out to the home being ready for the next. */
  cleanMinutes: number;
}

/** A night next to the stay that is free and has a price. */
export interface FreeNight {
  date: string;
  /** What it costs this party at today's price, before the discount. */
  minor: number;
  /** The stay may begin with this night (before the stay) or end with it (after). */
  edge: boolean;
}

/** What lies on one side of a stay, in the same unit. */
export interface StaySide {
  /** When other guests leave on the arrival day, or arrive on the departure day, as agreed. */
  guests: string | null;
  /** The night in between is closed: the owner is there, or works are on. */
  blocked: boolean;
  /** Somebody could still book that night, and would then leave (or arrive) on the same day. */
  forSale: boolean;
  /** Free nights next to the stay, nearest first, without a gap. */
  nights: readonly FreeNight[];
}

/** Taxes the booking page adds on top of a price, and how many adults the city counts. */
export interface StayTaxes {
  rules: TaxRules;
  adults: number;
}

/** What the guest pays, and the taxes that are part of it. */
export interface OfferPrice {
  minor: number;
  vatMinor: number;
  cityTaxMinor: number;
}

/** One stay as the offers see it. */
export interface OfferStay {
  status: "new" | "modified" | "cancelled";
  arrivalDate: string;
  departureDate: string;
  /** The house times of the property. */
  checkInTime: string;
  checkOutTime: string;
  /** The booking's currency, in which the guest pays. */
  currency: string;
  /** The currency of the listing's own prices: a channel may have sold the stay in another. */
  sellsIn: string;
  /** What this guest pays for a night on average, minor units. */
  nightMinor: number;
  checkedIn: boolean;
  left: boolean;
  /** The channel that changes the dates of its own bookings; `null` for a direct booking. */
  channel: string | null;
  /** `null` on a channel's booking, whose prices have the taxes in them. */
  taxes: StayTaxes | null;
  before: StaySide;
  after: StaySide;
}

/** Now, on the property's own clock. */
export interface OfferMoment {
  today: string;
  now: string;
}

export interface TimeOption extends OfferPrice {
  time: string;
  /** The night next to the stay comes off sale with it, or a new guest could be in the way. */
  closesNight: boolean;
}

export interface NightOption extends OfferPrice {
  side: "before" | "after";
  nights: number;
  arrivalDate: string;
  departureDate: string;
  /** The same nights without the discount, taxes included. */
  fullMinor: number;
  /** Each added night with its price before taxes, for the booking. */
  nightly: Readonly<Record<string, number>>;
}

export type WhyClosed =
  | { kind: "off" }
  | { kind: "cancelled" }
  /** The moment has passed. */
  | { kind: "over" }
  /** This guest has a time agreed for that day; only the team changes it. */
  | { kind: "agreed"; at: string }
  /** Shown to the guest from this day. */
  | { kind: "too_early"; opens: string }
  /** Other guests leave that morning at `at`; the home is ready at `ready`. */
  | { kind: "guests_leave"; at: string; ready: string }
  /** Other guests arrive that day at `at`; the clean has to start by `latest`. */
  | { kind: "guests_arrive"; at: string; latest: string }
  | { kind: "blocked" }
  /** No free night on either side. */
  | { kind: "nights_taken" }
  /** The price is set in another currency than the listing sells in. */
  | { kind: "currency" }
  /** A share of the night, and what the guest pays for a night is not known. */
  | { kind: "no_price" }
  /** The limit leaves no hour to sell. */
  | { kind: "no_hours" };

export type StayOffer =
  | {
      kind: TimeOfferKind;
      state: "open";
      ask: boolean;
      /** The day it is for: a stay whose dates move needs a new one. */
      day: string;
      standard: string;
      options: readonly TimeOption[];
    }
  | {
      kind: "extra_night";
      state: "open";
      ask: boolean;
      /** The channel where the dates have to be changed, for a booking made there. */
      channel: string | null;
      options: readonly NightOption[];
    }
  | { kind: StayOfferKind; state: "closed"; why: WhyClosed };

/** What the guest picked. */
export type OfferChoice =
  | { kind: TimeOfferKind; time: string }
  | { kind: "extra_night"; side: "before" | "after"; nights: number };

/**
 * requested: waits for the host. confirmed: agreed, on the bill, everybody told.
 * declined: the host said no. withdrawn: the guest took it back. cancelled: called off after
 * it was agreed. lapsed: the stay moved or was cancelled, so it no longer applies.
 */
export const EXTRA_STATES = [
  "requested",
  "confirmed",
  "declined",
  "withdrawn",
  "cancelled",
  "lapsed",
] as const;
export type ExtraState = (typeof EXTRA_STATES)[number];

/** A stay offer that was taken, or one of the host's own extras. */
export type StayExtraKind = StayOfferKind | "extra";
