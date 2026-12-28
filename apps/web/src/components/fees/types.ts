import type {
  KeptShare,
  ListingPricing,
  Markups,
  OtaChannel,
  PricingDiscounts,
  StayFee,
  TaxRules,
} from "@pms/core";
import type { ListingFeesState, MarkupState } from "@pms/db";

/** Wire types of the fees and discounts page (spec 10 §10.2b), shared by the server and the browser. */

/** What a direct stay pays on top of its nights, and gets off them. */
export interface Charges {
  fees: StayFee[];
  discounts: PricingDiscounts;
  taxes: TaxRules;
}

/**
 * What one channel adds to the prices it is sent (spec 06 §6.6), as set here, and whether it does.
 * `off`: the place is not on that channel; `later`: it goes along when the connection is switched
 * on; `own`: set here, but the channel was never told this figure; the rest is what came of it.
 */
export interface ChannelAdds {
  channel: OtaChannel;
  markupBps: number;
  state: "off" | "later" | "own" | MarkupState;
  /** Why the channel did not take it. */
  error: string | null;
  /** What it still adds instead, when that is known. */
  nowBps: number | null;
  /** What it keeps of what guests pay, from the commissions on this host's own bookings. */
  keeps: KeptShare | null;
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
  /** Every channel a markup can be set for, in one order everywhere. */
  adds: ChannelAdds[];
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
  /** Every channel's markup; one that differs is sent to its channel. */
  markupBps?: Markups | undefined;
  /** Channels that are told their markup again although it is the same. */
  tell?: OtaChannel[] | undefined;
}

export type SaveAnswer =
  /** `before` puts everything back: what each place had of what was changed. */
  | {
      ok: true;
      places: number;
      /** Listings whose fees are on their way to Airbnb. */
      toAirbnb: number;
      /** Channels that are being told a new markup. */
      told: OtaChannel[];
      before: ChargesChange[];
    }
  | { ok: false };

/** What the listing charges on Airbnb now, or why that cannot be read. */
export type OnAirbnb = { ok: true; listing: ListingPricing } | { ok: false };
