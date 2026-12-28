import type { RateCell } from "../inventory/ari.js";
import type { DirectDiscountKind } from "../pricing/direct-discounts.js";

/** Spec 10 §10.2: what the guest asked for. */
export interface SearchQuery {
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  childAges?: number[];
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
  /** VAT-style percentage on room and extras, basis points. */
  vatBps: number;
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

/** Why the price went down: the guest's code, or a discount every direct booking like it gets. */
export interface QuoteDiscount {
  kind: "promo" | DirectDiscountKind;
  /** The share taken off, in basis points; null for a code worth a fixed amount. */
  bps: number | null;
  /** Nights or days ahead the discount asks for; null for a code. */
  threshold: number | null;
}

/** Everything itemised before payment (BE-1). */
export interface Quote {
  currency: string;
  nights: number;
  /** What each night costs before the discount; absent on quotes stored before it was kept. */
  nightly?: Record<string, number>;
  roomMinor: number;
  extrasMinor: number;
  extras: Array<{ id: string; name: string; quantity: number; amountMinor: number }>;
  discountMinor: number;
  /** The code that was counted; null when the stay's own discount is larger. */
  promoCode: string | null;
  /** Absent on quotes stored before direct discounts existed. */
  discount?: QuoteDiscount | null;
  /** The code is good, but this stay already gets at least as much off without it. */
  promoBeaten?: boolean;
  vatMinor: number;
  cityTaxMinor: number;
  totalMinor: number;
  dueNowMinor: number;
  /** How the stay is paid for, for a page that says it in the guest's language. */
  due?: "prepay" | "deposit" | "card_on_file" | "pay_at_property";
  /** The same in English, for quotes stored before `due` existed and for the API. */
  dueNowLabel: string;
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
