import { byText } from "../shared/order.js";
import type { ListingFee, ListingPricing, ListingRule } from "../connectivity/port.js";
import { DEFAULT_PRICING, type PricingDiscounts } from "../pricing/defaults.js";
import { Money } from "../shared/money.js";
import { MONTHLY_NIGHTS, WEEKLY_NIGHTS, type StayFee } from "./stay-price.js";

/**
 * The fees and discounts of a property as Airbnb writes them, and back (spec 10 §10.2b), so a
 * host sets a cleaning fee once. Airbnb is told only what it can charge the way we do; the rest
 * is named with the reason, never bent into something close. Taxes stay as they are on Airbnb,
 * where the host attests to them.
 *
 * Persona: the owner-operator who has the same cleaning fee typed in three places.
 */

/** Airbnb's cleaning fee for short stays is for one or two nights. */
export const AIRBNB_SHORT_STAY = 2;

const CLEANING = "PASS_THROUGH_CLEANING_FEE";
const SHORT_CLEANING = "PASS_THROUGH_SHORT_TERM_CLEANING_FEE";
const LINEN = "PASS_THROUGH_LINEN_FEE";
const PET = "PASS_THROUGH_PET_FEE";
const OURS = [CLEANING, SHORT_CLEANING, LINEN, PET];

export interface StayPricing {
  fees: StayFee[];
  discounts: PricingDiscounts;
}

/** Why Airbnb cannot charge a fee or give a discount the way it is set here. */
export type NotOnAirbnb =
  /** Airbnb has no fee a host names. */
  | "own_name"
  /** Whole units of the currency only. */
  | "decimals"
  /** Only for some lengths of stay, which Airbnb knows for a cleaning fee up to two nights. */
  | "some_stays"
  /** Charged per person or per stay where Airbnb does not. */
  | "per"
  /** A second fee of a kind Airbnb takes once. */
  | "second"
  /** Booked ahead by a number of days that is not whole months. */
  | "months";

export interface LeftOut {
  /** The fee's id, or the discount's name. */
  id: string;
  why: NotOnAirbnb;
}

/** Whole units of a currency, or null when the amount has a fraction. */
function wholeUnits(minor: number, currency: string): number | null {
  const unit = 10 ** Money.exponent(currency);
  return minor % unit === 0 ? minor / unit : null;
}

const flat = (
  type: string,
  amount: number,
  charge: ListingFee["charge"] = "PER_GROUP",
  period: ListingFee["period"] = "PER_BOOKING",
): ListingFee => ({ type, amountType: "flat", amount, charge, period });

/**
 * What the listing should have to charge a stay as we do. Everything of Airbnb's own that we do
 * not manage (a resort fee, a deposit, a discount after two weeks) stays.
 */
export function listingWithOurs(
  current: ListingPricing,
  ours: StayPricing,
): { next: ListingPricing; left: LeftOut[] } {
  const left: LeftOut[] = [];
  const fees: ListingFee[] = current.fees.filter((f) => !OURS.includes(f.type));
  let extra: { included: number; price: number } | null = null;
  const hasShort = ours.fees.some((f) => f.kind === "cleaning" && forShortStays(f));
  for (const f of ours.fees) {
    const amount = wholeUnits(f.amountMinor, current.currency);
    const line = amount === null ? "decimals" : airbnbFee(f, amount, hasShort);
    if (typeof line === "string") {
      left.push({ id: f.id, why: line });
      continue;
    }
    if (line === null) {
      if (extra) left.push({ id: f.id, why: "second" });
      else extra = { included: f.includedGuests ?? 1, price: amount! };
      continue;
    }
    if (fees.some((x) => x.type === line.type)) left.push({ id: f.id, why: "second" });
    else fees.push(line);
  }
  const { rules, left: noRule } = airbnbRules(ours.discounts);
  return {
    next: {
      ...current,
      guestsIncluded: extra?.included ?? current.guestsIncluded,
      pricePerExtraPerson: extra?.price ?? 0,
      fees,
      rules: [...current.rules.filter((r) => !managedRule(r)), ...rules],
    },
    left: [...left, ...noRule],
  };
}

const forShortStays = (f: StayFee): boolean =>
  f.maxNights === AIRBNB_SHORT_STAY && (f.minNights ?? 1) === 1;

/** A line for Airbnb, null for the guests included in the price, or why it cannot have one. */
function airbnbFee(f: StayFee, amount: number, hasShort: boolean): ListingFee | null | NotOnAirbnb {
  if (f.kind === "other") return "own_name";
  const everyStay = f.minNights === null && f.maxNights === null;
  if (f.kind === "cleaning") {
    if (f.per !== "stay") return "per";
    if (forShortStays(f)) return flat(SHORT_CLEANING, amount);
    // on Airbnb the fee for short stays takes the place of the other one, it does not add to it
    const rest = hasShort
      ? f.minNights === AIRBNB_SHORT_STAY + 1 && f.maxNights === null
      : everyStay;
    return rest ? flat(CLEANING, amount) : "some_stays";
  }
  if (!everyStay) return "some_stays";
  switch (f.kind) {
    case "linen":
      return flat(LINEN, amount, f.per === "guest" ? "PER_PERSON" : "PER_GROUP");
    case "pet":
      return flat(PET, amount, "PER_PET", f.per === "night" ? "PER_NIGHT" : "PER_BOOKING");
    case "extra_guest":
      return f.per === "night" ? null : "per";
  }
}

const managedRule = (r: ListingRule): boolean =>
  r.type !== "STAYED_AT_LEAST_X_DAYS" || r.days === WEEKLY_NIGHTS || r.days === MONTHLY_NIGHTS;

function airbnbRules(d: PricingDiscounts): { rules: ListingRule[]; left: LeftOut[] } {
  const rules: ListingRule[] = [];
  const left: LeftOut[] = [];
  const add = (type: ListingRule["type"], days: number, bps: number | null) => {
    if (bps !== null && bps > 0) rules.push({ type, days, percent: bps / 100 });
  };
  add("STAYED_AT_LEAST_X_DAYS", WEEKLY_NIGHTS, d.weeklyBps);
  add("STAYED_AT_LEAST_X_DAYS", MONTHLY_NIGHTS, d.monthlyBps);
  // docs: airbnb-api: "Must be a multiple of 28 or 30 for BOOKED_BEYOND_AT_LEAST_X_DAYS, and at
  // most 28 for BOOKED_WITHIN_AT_MOST_X_DAYS"
  if (d.earlyBirdDays % 28 === 0 || d.earlyBirdDays % 30 === 0)
    add("BOOKED_BEYOND_AT_LEAST_X_DAYS", d.earlyBirdDays, d.earlyBirdBps);
  else if (d.earlyBirdBps) left.push({ id: "early_bird", why: "months" });
  if (d.lastMinuteDays <= 28)
    add("BOOKED_WITHIN_AT_MOST_X_DAYS", d.lastMinuteDays, d.lastMinuteBps);
  else if (d.lastMinuteBps) left.push({ id: "last_minute", why: "months" });
  return { rules, left };
}

/** What a listing charges on Airbnb, in our own terms: to compare, or to start a property with. */
export function oursFromListing(listing: ListingPricing): StayPricing {
  const minor = (units: number): number =>
    Money.parse(String(Math.max(0, Math.trunc(units))), listing.currency).minor;
  const fee = (
    kind: StayFee["kind"],
    amount: number,
    per: StayFee["per"],
    over: Partial<StayFee> = {},
  ): StayFee => ({
    id: over.id ?? kind,
    kind,
    name: null,
    amountMinor: minor(amount),
    per,
    includedGuests: null,
    minNights: null,
    maxNights: null,
    ...over,
  });
  const fees: StayFee[] = [];
  const flatFee = (type: string) =>
    listing.fees.find((f) => f.type === type && f.amountType === "flat" && f.amount > 0);
  const short = flatFee(SHORT_CLEANING);
  const cleaning = flatFee(CLEANING);
  if (cleaning)
    fees.push(
      fee("cleaning", cleaning.amount, "stay", short ? { minNights: AIRBNB_SHORT_STAY + 1 } : {}),
    );
  if (short)
    fees.push(
      fee("cleaning", short.amount, "stay", {
        id: "cleaning_short",
        maxNights: AIRBNB_SHORT_STAY,
      }),
    );
  const linen = flatFee(LINEN);
  if (linen)
    fees.push(fee("linen", linen.amount, linen.charge === "PER_PERSON" ? "guest" : "stay"));
  const pet = flatFee(PET);
  if (pet) fees.push(fee("pet", pet.amount, pet.period === "PER_NIGHT" ? "night" : "stay"));
  if (listing.pricePerExtraPerson > 0)
    fees.push(
      fee("extra_guest", listing.pricePerExtraPerson, "night", {
        includedGuests: Math.max(1, listing.guestsIncluded),
      }),
    );
  const D = DEFAULT_PRICING.discounts;
  const bps = (r: ListingRule | undefined): number | null =>
    r && r.percent > 0 ? Math.round(r.percent * 100) : null;
  const rule = (type: ListingRule["type"], days?: number) =>
    listing.rules.find((r) => r.type === type && (days === undefined || r.days === days));
  const early = rule("BOOKED_BEYOND_AT_LEAST_X_DAYS");
  const late = rule("BOOKED_WITHIN_AT_MOST_X_DAYS");
  return {
    fees,
    discounts: {
      weeklyBps: bps(rule("STAYED_AT_LEAST_X_DAYS", WEEKLY_NIGHTS)),
      monthlyBps: bps(rule("STAYED_AT_LEAST_X_DAYS", MONTHLY_NIGHTS)),
      earlyBirdBps: bps(early),
      earlyBirdDays: early?.days ?? D.earlyBirdDays,
      lastMinuteBps: bps(late),
      lastMinuteDays: late?.days ?? D.lastMinuteDays,
    },
  };
}

/** The same charges on both sides, whatever order Airbnb lists them in. */
export function sameListing(a: ListingPricing, b: ListingPricing): boolean {
  const key = (p: ListingPricing): string =>
    JSON.stringify([
      p.currency,
      p.pricePerExtraPerson,
      // how many guests are included says nothing while nobody pays for one more
      p.pricePerExtraPerson > 0 ? p.guestsIncluded : null,
      p.fees
        .filter((f) => f.amount > 0)
        .map((f) => [f.type, f.amountType, f.amount, f.charge, f.period].join())
        .sort(byText),
      p.rules
        .filter((r) => r.percent > 0)
        .map((r) => [r.type, r.days, r.percent].join())
        .sort(byText),
    ]);
  return key(a) === key(b);
}
