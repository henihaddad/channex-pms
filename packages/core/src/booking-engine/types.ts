import type { RateCell } from "../inventory/ari.js";
import type { DepositTerms } from "../operations/deposit.js";
import type { PromoProblem } from "./search.js";
import type { ChargedExtra, ChargedFee, StayDiscount } from "./stay-price.js";

/** Spec 10 §10.2: what the guest asked for. */
export interface SearchQuery {
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  childAges?: number[];
  /** Pets change the price (a pet fee), never what is available. */
  pets?: number;
  promoCode?: string | null;
}

/** One sellable room type × rate plan for the query, priced for the party (BE-1, BE-4). */
export interface Offer {
  propertyId: string;
  roomTypeId: string;
  roomTypeTitle: string;
  ratePlanId: string;
  ratePlanTitle: string;
  currency: string;
  nights: number;
  nightly: Record<string, number>;
  roomMinor: number;
  /** Rooms of this type left for every night of the stay, after bookings, blocks and holds. */
  available: number;
  directOnly: boolean;
  mealPlan: string | null;
}

export interface PromoCode {
  code: string;
  kind: "percent" | "amount";
  value: number;
  validFrom: string | null;
  validTo: string | null;
  stayFrom: string | null;
  stayTo: string | null;
  minNights: number | null;
  maxUses: number | null;
  uses: number;
  singleUse: boolean;
  active: boolean;
  propertyId: string | null;
}

export interface Extra {
  id: string;
  name: string;
  priceMinor: number;
  per: "stay" | "night" | "person";
}

export interface TaxRules {
  /** VAT-style percentage on the nights, the fees and the extras, basis points. */
  vatBps: number;
  /** The prices already contain the VAT, as they must for guests in the EU; missing means added on top. */
  vatIncluded?: boolean;
  /** City or tourist tax per person per night, minor units. */
  cityTaxPerPersonNightMinor: number;
  /** Cap on taxed nights for the city tax (many cities cap at 7); null = uncapped. */
  cityTaxMaxNights: number | null;
}

export type GuaranteePolicy =
  | { kind: "card_on_file" }
  | { kind: "deposit_fixed"; amountMinor: number }
  | { kind: "deposit_percent"; percentBps: number }
  | { kind: "prepay" }
  | { kind: "pay_at_property" };

/**
 * What is taken when the guest books: the whole stay, a part of it, a card kept as a
 * guarantee, or nothing until the property is paid on site.
 */
export type DueNow = "full" | "part" | "card_on_file" | "pay_at_property";

/** Everything itemised before payment (BE-1). */
export interface Quote {
  currency: string;
  nights: number;
  /** The nights at the calendar's price, before any discount. */
  roomMinor: number;
  /** The same, night by night; null on a quote stored before this was kept. */
  nightly: Record<string, number> | null;
  fees: ChargedFee[];
  feesMinor: number;
  extrasMinor: number;
  extras: ChargedExtra[];
  discountMinor: number;
  discount: StayDiscount | null;
  /** The guest's code was good, but the stay already earns at least as much. */
  codeBeaten: boolean;
  /** Why the guest's code takes nothing off, when it does not. */
  codeProblem: PromoProblem | null;
  promoCode: string | null;
  vatMinor: number;
  /** The prices contain the VAT: `vatMinor` is part of the total, not added to it. */
  vatIncluded: boolean;
  cityTaxMinor: number;
  totalMinor: number;
  dueNowMinor: number;
  dueNow: DueNow;
  /**
   * What the payment plan asks for today where no card can be charged: the booking is made without
   * waiting for it, and the host settles it with the guest.
   */
  byHandMinor: number;
  /** What the payment plan takes after booking, in due order. */
  later: Array<{ dueOn: string; amountMinor: number }>;
  /** What no payment asks for before: paid at the property. */
  onSiteMinor: number;
  /**
   * A card is asked for and kept, where it can be: it pays what comes later on its day, or stands as
   * the guarantee.
   */
  keepCard: boolean;
  /** The damage deposit asked for before arrival; never part of the price. */
  deposit: DepositTerms | null;
}

export interface Hold {
  id: string;
  roomTypeId: string;
  arrivalDate: string;
  departureDate: string;
  rooms: number;
  expiresAt: string;
  state: "held" | "converted" | "expired" | "released";
}

export interface SearchableRoomType {
  roomTypeId: string;
  title: string;
  maxOccupancy: number;
  /** availability_day.available per date (after bookings, blocks and holds). */
  availability: ReadonlyMap<string, number>;
  ratePlans: Array<{
    ratePlanId: string;
    title: string;
    currency: string;
    directOnly: boolean;
    mealPlan: string | null;
    cells: readonly RateCell[];
  }>;
}
