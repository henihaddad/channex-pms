import type { ListingPricing, PricingDiscounts, StayFee, TaxRules } from "@pms/core";
import type { ListingFeesState } from "@pms/db";

/** Wire types of the fees and discounts page (spec 10 §10.2b), shared by the server and the browser. */

/** What a direct stay pays on top of its nights, and gets off them. */
export interface Charges {
  fees: StayFee[];
  discounts: PricingDiscounts;
  taxes: TaxRules;
}

export interface FeePlace extends Charges {
  propertyId: string;
  name: string;
  city: string | null;
  photoUrl: string | null;
  currency: string;
  /** The middle price of the next 90 nights, for the worked example. */
  nightMinor: number | null;
  maxGuests: number;
  /** Null when the place is not on Airbnb. */
  airbnb: {
    /** Bookings and prices go both ways; before that nothing can be sent. */
    active: boolean;
    /** Null while Airbnb keeps fees of its own. */
    follows: { state: ListingFeesState; error: string | null } | null;
  } | null;
}

export interface FeesOverview {
  places: FeePlace[];
  /** The property's day, for "booked this many days ahead" in the example. */
  today: string;
  can: { change: boolean; taxes: boolean; airbnb: boolean };
}

/** One place's part of a save: what is left out stays as it is. */
export interface ChargesChange {
  propertyId: string;
  fees?: StayFee[] | undefined;
  discounts?: PricingDiscounts | undefined;
  taxes?: TaxRules | undefined;
  /** True: Airbnb charges the same from now on; false: Airbnb keeps its own. */
  airbnb?: boolean | undefined;
}

export type SaveAnswer =
  /** `before` puts everything back: what each place had of what was changed. */
  { ok: true; places: number; toAirbnb: number; before: ChargesChange[] } | { ok: false };

/** What the listing charges on Airbnb now, or why that cannot be read. */
export type OnAirbnb = { ok: true; listing: ListingPricing } | { ok: false };
