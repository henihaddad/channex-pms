import {
  earnedDiscount,
  MONTHLY_NIGHTS,
  nightsForTotal,
  shareOf,
  stayCharges,
  WEEKLY_NIGHTS,
  type DiscountKind,
  type StayChargesInput,
  type StayDiscount,
} from "../booking-engine/stay-price.js";
import type { StayTerms } from "../booking-engine/stay-lines.js";
import type { PricingDiscounts } from "../pricing/defaults.js";
import { spreadTotal } from "../reservations/front-office.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";

/** What a stay sold here comes to, part by part. Amounts are minor units. */
export interface StaySum {
  /** With any discount already off. */
  nightsMinor: number;
  feesMinor: number;
  extrasMinor: number;
  /** Added on top. A VAT the prices contain is no part of its own. */
  vatMinor: number;
  cityTaxMinor: number;
  /** What was written on the bill, or taken off it, by hand. */
  otherMinor: number;
  totalMinor: number;
}

export interface StayChangeInput {
  currency: string;
  /** Each night as it was sold, any discount already off. */
  before: Readonly<Record<string, number>>;
  from: string;
  to: string;
  /** What the calendar asks for a night now. */
  rates: ReadonlyMap<string, number>;
  /** The property's own day, and the discounts a stay earns by itself at the moment. */
  today: string;
  discounts: PricingDiscounts | null;
  /** What the booking was sold on; null for one made before that was kept. */
  terms: Pick<StayTerms, "pets" | "fees" | "waived" | "extras" | "taxes" | "discount"> | null;
  party: { adults: number; children: number };
  otherMinor: number;
}

export interface StayChangePrice {
  /** Each night of the new stay, any discount already off. */
  nightly: Record<string, number>;
  before: StaySum;
  after: StaySum;
  /** Nights the guest already had, at the price they agreed. */
  kept: number;
  /** Nights the change adds, at today's price. */
  added: number;
  /** Nights the rate plan has no price for; they take this stay's own average night. */
  unpriced: string[];
  /** What the nights added get off today's price. */
  earned: { kind: DiscountKind; bps: number } | null;
  /** The nights kept were sold with this, for a stay longer than the new one. They keep it. */
  outgrown: { kind: DiscountKind; bps: number } | null;
  /** What is off the nights now, for the bill. */
  discount: StayDiscount | null;
  /** The least a total agreed by hand can be: everything but the nights. */
  leastMinor: number;
}

const sum = (nightly: Readonly<Record<string, number>>): number =>
  Object.values(nightly).reduce((a, b) => a + b, 0);

/** The stay's own charges for so many nights; nothing for a booking that has no terms. */
const chargesOf = (i: StayChangeInput, nights: number): Omit<StayChargesInput, "nightsMinor"> => ({
  currency: i.currency,
  nights,
  party: { ...i.party, pets: i.terms?.pets ?? 0 },
  fees: i.terms?.fees ?? [],
  waived: i.terms?.waived ?? [],
  extras: i.terms?.extras ?? [],
  taxes: i.terms?.taxes ?? { vatBps: 0, cityTaxPerPersonNightMinor: 0, cityTaxMaxNights: null },
});

function addUp(i: StayChangeInput, nightly: Readonly<Record<string, number>>): StaySum {
  const nightsMinor = sum(nightly);
  const c = stayCharges({ ...chargesOf(i, Object.keys(nightly).length), nightsMinor });
  return {
    nightsMinor,
    feesMinor: c.feesMinor,
    extrasMinor: c.extrasMinor,
    vatMinor: c.vatIncluded ? 0 : c.vatMinor,
    cityTaxMinor: c.cityTaxMinor,
    otherMinor: i.otherMinor,
    totalMinor: nightsMinor + c.chargesMinor + i.otherMinor,
  };
}

/** The part of the stay's discount that was off these of its nights. */
function discountKept(i: StayChangeInput, keptMinor: number): StayDiscount | null {
  const sold = i.terms?.discount;
  if (!sold || sold.amountMinor <= 0) return null;
  const whole = sum(i.before);
  const amountMinor =
    whole === keptMinor
      ? sold.amountMinor
      : whole === 0
        ? 0
        : Money.of(sold.amountMinor, i.currency).multiply(keptMinor, whole, "half-up").minor;
  return amountMinor > 0 ? { ...sold, amountMinor } : null;
}

/** Two parts of one stay sold with a discount each: one line when it is the same, else "Discount". */
function joined(a: StayDiscount | null, b: StayDiscount | null): StayDiscount | null {
  if (!a || !b) return a ?? b;
  const amountMinor = a.amountMinor + b.amountMinor;
  return a.kind === b.kind && a.bps === b.bps && a.code === b.code
    ? { ...a, amountMinor }
    : { kind: "code", code: null, bps: null, amountMinor };
}

const LENGTH: Partial<Record<DiscountKind, number>> = {
  weekly: WEEKLY_NIGHTS,
  monthly: MONTHLY_NIGHTS,
};

/**
 * What a stay costs after its dates change (spec 08 §8.4), all in. A guest who extends keeps the
 * price they agreed for the nights they already have, and pays today's for the new ones, less
 * the discount a stay as long as the new one earns; the fees and taxes are those the booking was
 * sold on, counted again. A night nobody priced takes the average of the stay, so the host sees
 * a figure to correct and not a free night.
 */
export function priceStayChange(i: StayChangeInput): StayChangePrice {
  const first = LocalDate.parse(i.from);
  const nights = first.daysUntil(LocalDate.parse(i.to));
  const paid = Object.values(i.before);
  const average = paid.length > 0 ? Math.round(sum(i.before) / paid.length) : 0;
  const earned =
    i.discounts && earnedDiscount(i.discounts, nights, LocalDate.parse(i.today).daysUntil(first));
  const nightly: Record<string, number> = {};
  const unpriced: string[] = [];
  let keptMinor = 0;
  let kept = 0;
  let offMinor = 0;
  for (let n = 0; n < nights; n++) {
    const date = first.plusDays(n).toString();
    const agreed = i.before[date];
    if (agreed !== undefined) {
      nightly[date] = agreed;
      keptMinor += agreed;
      kept++;
      continue;
    }
    const rate = i.rates.get(date);
    // the stay's average already has its own discount off
    const off = rate !== undefined && earned ? shareOf(rate, earned.bps, i.currency) : 0;
    if (rate === undefined) unpriced.push(date);
    nightly[date] = (rate ?? average) - off;
    offMinor += off;
  }
  const sold = discountKept(i, keptMinor);
  const needs = sold ? LENGTH[sold.kind] : undefined;
  return {
    nightly,
    before: addUp(i, i.before),
    after: addUp(i, nightly),
    kept,
    added: nights - kept,
    unpriced,
    earned: offMinor > 0 && earned ? earned : null,
    outgrown:
      sold && sold.bps !== null && needs !== undefined && nights < needs
        ? { kind: sold.kind, bps: sold.bps }
        : null,
    discount: joined(
      sold,
      offMinor > 0 && earned ? { ...earned, code: null, amountMinor: offMinor } : null,
    ),
    // more may have been taken off by hand than the fees and taxes come to
    leastMinor: Math.max(
      0,
      stayCharges({ ...chargesOf(i, nights), nightsMinor: 0 }).chargesMinor + i.otherMinor,
    ),
  };
}

/**
 * The same change for a total agreed with the guest, fees and taxes inside: the nights carry the
 * difference. Null when the fees and taxes alone come to more.
 */
export function agreeStayChange(i: StayChangeInput, totalMinor: number): StayChangePrice | null {
  const price = priceStayChange(i);
  if (totalMinor === price.after.totalMinor) return price;
  const nights = price.kept + price.added;
  const nightsMinor = nightsForTotal(chargesOf(i, nights), totalMinor - i.otherMinor);
  if (nightsMinor === null) return null;
  const nightly = spreadTotal(price.nightly, nightsMinor);
  return { ...price, nightly, after: addUp(i, nightly), discount: null };
}

/** Why the dates of a stay cannot be changed here, before any price or availability is looked at. */
export type StayFixed =
  /** Sold by a channel: the guest or the host changes it there and the change comes back. */
  | "channel"
  | "cancelled"
  /** The guest has left, or never came. */
  | "over"
  /** The guest is in the house: the check-out can move, the arrival is history. */
  | "arrived"
  /** One booking of several rooms: each room's dates are changed on its reservation. */
  | "several_rooms"
  | "no_room_type";

export function stayFixed(i: {
  direct: boolean;
  status: string;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  rooms: number;
  mapped: boolean;
  from: string;
  /** The arrival asked for. */
  newFrom: string;
}): StayFixed | null {
  if (i.status === "cancelled") return "cancelled";
  if (!i.direct) return "channel";
  if (i.state === "checked_out" || i.state === "no_show") return "over";
  if (i.rooms > 1) return "several_rooms";
  if (!i.mapped) return "no_room_type";
  if (i.state === "checked_in" && i.newFrom !== i.from) return "arrived";
  return null;
}
