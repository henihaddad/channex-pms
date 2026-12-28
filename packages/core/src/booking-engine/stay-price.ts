import type { PricingDiscounts } from "../pricing/defaults.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import type { Extra, TaxRules } from "./types.js";

/**
 * What a direct stay costs, all in (spec 10 §10.2, BE-1): the nights, one discount, the
 * property's fees, the extras the guest chose, and the taxes. The booking site, the staff
 * form, a change of dates and the inbox answers all price a stay here, so a guest is never
 * quoted one figure and charged another.
 *
 * Personas: the guest who wants the whole price before booking, and the owner-operator who
 * is tired of adding the cleaning fee by hand.
 */

export const FEE_KINDS = ["cleaning", "linen", "pet", "extra_guest", "other"] as const;
export type FeeKind = (typeof FEE_KINDS)[number];

export const FEE_UNITS = ["stay", "night", "guest", "guest_night"] as const;
export type FeeUnit = (typeof FEE_UNITS)[number];

/**
 * The units a kind of fee can be charged by. A pet fee is always per pet and an extra-guest
 * fee always per extra guest: there the unit says only whether every night counts.
 */
export const FEE_UNITS_OF: Record<FeeKind, readonly FeeUnit[]> = {
  cleaning: ["stay", "guest"],
  linen: ["guest", "stay"],
  pet: ["stay", "night"],
  extra_guest: ["night", "stay"],
  other: ["stay", "night", "guest", "guest_night"],
};

/** Something every stay pays on top of its nights. */
export interface StayFee {
  id: string;
  kind: FeeKind;
  /** Only an `other` fee carries a name; the rest are named in the reader's language. */
  name: string | null;
  amountMinor: number;
  per: FeeUnit;
  /** `extra_guest`: how many guests the nightly price covers. */
  includedGuests: number | null;
  /** Only stays of this length or longer, or this length or shorter, pay it. */
  minNights: number | null;
  maxNights: number | null;
}

export const MAX_FEES = 12;
const MAX_FEE_MINOR = 100_000_000;
const NAME_LENGTH = 60;

const whole = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

/** `cleaning`, then `cleaning_2`, …: an id none of these fees has. */
export function freeFeeId(kind: FeeKind, fees: readonly Pick<StayFee, "id">[]): string {
  const taken = new Set(fees.map((f) => f.id));
  let id: string = kind;
  for (let n = 2; taken.has(id); n++) id = `${kind}_${String(n)}`;
  return id;
}

/**
 * Read stored fees defensively: a row that is not a fee is dropped, never guessed at, so an
 * edited or older setting can lower what a guest pays by mistake but never invent a charge.
 */
export function parseStayFees(raw: unknown): StayFee[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: StayFee[] = [];
  for (const item of raw as unknown[]) {
    if (out.length >= MAX_FEES) break;
    const o = (item ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    const kind = FEE_KINDS.find((k) => k === o.kind);
    const amountMinor = whole(o.amountMinor, 1, MAX_FEE_MINOR);
    const name = typeof o.name === "string" ? o.name.trim().slice(0, NAME_LENGTH) : "";
    if (id === "" || id.length > 64 || seen.has(id) || !kind || amountMinor === null) continue;
    if (kind === "other" && name === "") continue;
    const units = FEE_UNITS_OF[kind];
    const minNights = whole(o.minNights, 1, 365);
    const maxNights = whole(o.maxNights, 1, 365);
    // a range nobody can stay in is a typo: the fee would silently never be charged
    if (minNights !== null && maxNights !== null && minNights > maxNights) continue;
    seen.add(id);
    out.push({
      id,
      kind,
      name: kind === "other" ? name : null,
      amountMinor,
      per: units.find((u) => u === o.per) ?? units[0]!,
      includedGuests: kind === "extra_guest" ? (whole(o.includedGuests, 1, 50) ?? 2) : null,
      minNights,
      maxNights,
    });
  }
  return out;
}

export type FeeProblem = "name" | "amount" | "nights";

/** What is wrong with a fee as it was typed: a form says it, where reading would drop the fee. */
export function stayFeeProblem(
  f: Pick<StayFee, "kind" | "name" | "amountMinor" | "minNights" | "maxNights">,
): FeeProblem | null {
  if (f.kind === "other" && (f.name ?? "").trim() === "") return "name";
  if (whole(f.amountMinor, 1, MAX_FEE_MINOR) === null) return "amount";
  if (f.minNights !== null && f.maxNights !== null && f.minNights > f.maxNights) return "nights";
  return null;
}

/** Who is staying, as far as the price is concerned. */
export interface StayParty {
  adults: number;
  children: number;
  pets: number;
}

export interface ChargedFee {
  id: string;
  kind: FeeKind;
  name: string | null;
  per: FeeUnit;
  unitMinor: number;
  quantity: number;
  amountMinor: number;
}

/** The fees a stay pays. A fee that comes to nothing (no pets, no extra guests) is left out. */
export function chargeFees(
  fees: readonly StayFee[],
  party: StayParty,
  nights: number,
  waived: readonly string[] = [],
): ChargedFee[] {
  const guests = party.adults + party.children;
  return fees.flatMap((f): ChargedFee[] => {
    if (waived.includes(f.id)) return [];
    if (f.minNights !== null && nights < f.minNights) return [];
    if (f.maxNights !== null && nights > f.maxNights) return [];
    const everyNight = f.per === "night" || f.per === "guest_night" ? nights : 1;
    const heads =
      f.kind === "pet"
        ? party.pets
        : f.kind === "extra_guest"
          ? Math.max(0, guests - (f.includedGuests ?? guests))
          : f.per === "guest" || f.per === "guest_night"
            ? guests
            : 1;
    const quantity = heads * everyNight;
    if (quantity <= 0) return [];
    return [
      {
        id: f.id,
        kind: f.kind,
        name: f.name,
        per: f.per,
        unitMinor: f.amountMinor,
        quantity,
        amountMinor: f.amountMinor * quantity,
      },
    ];
  });
}

export const WEEKLY_NIGHTS = 7;
export const MONTHLY_NIGHTS = 28;

export type DiscountKind = "monthly" | "weekly" | "early_bird" | "last_minute" | "code";

export interface StayDiscount {
  kind: DiscountKind;
  /** The share taken off the nights; null for a code worth a fixed amount. */
  bps: number | null;
  code: string | null;
  amountMinor: number;
}

/**
 * The discount a stay earns by itself. A stay gets one discount, the largest that applies:
 * they never add up, so an owner who offers 10 % for a week and 15 % for booking early never
 * finds a guest paying 25 % less.
 */
export function earnedDiscount(
  discounts: PricingDiscounts,
  nights: number,
  leadDays: number,
): { kind: Exclude<DiscountKind, "code">; bps: number } | null {
  const candidates: Array<{ kind: Exclude<DiscountKind, "code">; bps: number | null }> = [
    { kind: "monthly", bps: nights >= MONTHLY_NIGHTS ? discounts.monthlyBps : null },
    { kind: "weekly", bps: nights >= WEEKLY_NIGHTS ? discounts.weeklyBps : null },
    {
      kind: "early_bird",
      bps: leadDays >= discounts.earlyBirdDays ? discounts.earlyBirdBps : null,
    },
    {
      kind: "last_minute",
      bps: leadDays >= 0 && leadDays <= discounts.lastMinuteDays ? discounts.lastMinuteBps : null,
    },
  ];
  let best: { kind: Exclude<DiscountKind, "code">; bps: number } | null = null;
  for (const c of candidates)
    if (c.bps !== null && c.bps > 0 && (best === null || c.bps > best.bps))
      best = { kind: c.kind, bps: c.bps };
  return best;
}

/** Basis points of an amount, half-up, never more than the amount itself. */
export function shareOf(amountMinor: number, bps: number, currency: string): number {
  return Math.min(
    amountMinor,
    Money.of(amountMinor, currency).multiply(bps, 10_000, "half-up").minor,
  );
}

export interface ChosenExtra {
  extra: Extra;
  quantity: number;
}

export interface ChargedExtra {
  id: string;
  name: string;
  quantity: number;
  amountMinor: number;
}

/** What an extra costs for this party and stay: once, for every night, or for every guest. */
export function chargeExtra(
  { extra, quantity }: ChosenExtra,
  party: Pick<StayParty, "adults" | "children">,
  nights: number,
): ChargedExtra {
  const units =
    extra.per === "night" ? nights : extra.per === "person" ? party.adults + party.children : 1;
  return {
    id: extra.id,
    name: extra.name,
    quantity,
    amountMinor: extra.priceMinor * units * quantity,
  };
}

/** What stands for the city tax among the waived fees: some guests are exempt by law. */
export const CITY_TAX = "city_tax";

/** Everything a stay owes on top of its nights. */
export interface StayCharges {
  fees: ChargedFee[];
  feesMinor: number;
  extras: ChargedExtra[];
  extrasMinor: number;
  vatMinor: number;
  /** The prices already contain the VAT: it is shown for the record and adds nothing. */
  vatIncluded: boolean;
  cityTaxMinor: number;
  /** Fees, extras and taxes together, as they add to the nights. */
  chargesMinor: number;
}

export interface StayChargesInput {
  currency: string;
  /** The nights, after any discount. */
  nightsMinor: number;
  nights: number;
  party: StayParty;
  fees: readonly StayFee[];
  waived?: readonly string[];
  extras: readonly ChosenExtra[];
  taxes: TaxRules;
}

export function stayCharges(input: StayChargesInput): StayCharges {
  const fees = chargeFees(input.fees, input.party, input.nights, input.waived);
  const feesMinor = fees.reduce((n, f) => n + f.amountMinor, 0);
  const extras = input.extras
    .filter((e) => e.quantity > 0)
    .map((e) => chargeExtra(e, input.party, input.nights));
  const extrasMinor = extras.reduce((n, e) => n + e.amountMinor, 0);
  const taxable = Money.of(input.nightsMinor + feesMinor + extrasMinor, input.currency);
  const bps = input.taxes.vatBps;
  const vatIncluded = input.taxes.vatIncluded === true && bps > 0;
  const vatMinor = taxable.multiply(bps, vatIncluded ? 10_000 + bps : 10_000, "half-up").minor;
  const cap = input.taxes.cityTaxMaxNights;
  const taxedNights = cap === null ? input.nights : Math.min(input.nights, cap);
  const cityTaxMinor = input.waived?.includes(CITY_TAX)
    ? 0
    : input.taxes.cityTaxPerPersonNightMinor * input.party.adults * taxedNights;
  return {
    fees,
    feesMinor,
    extras,
    extrasMinor,
    vatMinor,
    vatIncluded,
    cityTaxMinor,
    chargesMinor: feesMinor + extrasMinor + (vatIncluded ? 0 : vatMinor) + cityTaxMinor,
  };
}

export interface StayPriceInput extends Omit<StayChargesInput, "nightsMinor"> {
  /** The nights at the calendar's price, before any discount. */
  roomMinor: number;
  arrivalDate: string;
  /** The property's own day when the guest books. */
  bookedOn: string;
  discounts: PricingDiscounts | null;
  /** The guest's promo code and what it is worth on these nights, already checked. */
  code?: { code: string; amountMinor: number; bps: number | null } | null | undefined;
}

export interface PricedStay extends StayCharges {
  roomMinor: number;
  discount: StayDiscount | null;
  /** The guest's code is worth no more than the discount the stay earns anyway. */
  codeBeaten: boolean;
  totalMinor: number;
}

export function priceStay(input: StayPriceInput): PricedStay {
  const leadDays = LocalDate.parse(input.bookedOn).daysUntil(LocalDate.parse(input.arrivalDate));
  const earned = input.discounts ? earnedDiscount(input.discounts, input.nights, leadDays) : null;
  let discount: StayDiscount | null = earned && {
    kind: earned.kind,
    bps: earned.bps,
    code: null,
    amountMinor: shareOf(input.roomMinor, earned.bps, input.currency),
  };
  const code = input.code ?? null;
  const codeMinor = code ? Math.max(0, Math.min(input.roomMinor, code.amountMinor)) : 0;
  // a tie goes to the stay's own discount, so a single-use code is not spent for nothing
  const codeBeaten = codeMinor > 0 && discount !== null && discount.amountMinor >= codeMinor;
  if (code && codeMinor > 0 && !codeBeaten)
    discount = { kind: "code", bps: code.bps, code: code.code, amountMinor: codeMinor };
  const nightsMinor = input.roomMinor - (discount?.amountMinor ?? 0);
  const charges = stayCharges({ ...input, nightsMinor });
  return {
    ...charges,
    roomMinor: input.roomMinor,
    discount,
    codeBeaten,
    totalMinor: nightsMinor + charges.chargesMinor,
  };
}

/**
 * What the nights cost when the whole stay is to come to `totalMinor`: a host agrees on one
 * figure on the phone, and the fees and taxes are inside it. Null when the charges alone come to
 * more. Where VAT is added on top, a total that no price of the nights gives is met to the
 * nearest minor unit.
 */
export function nightsForTotal(
  input: Omit<StayChargesInput, "nightsMinor">,
  totalMinor: number,
): number | null {
  const whole = (nightsMinor: number): number =>
    nightsMinor + stayCharges({ ...input, nightsMinor }).chargesMinor;
  if (totalMinor < whole(0)) return null;
  const bare = stayCharges({ ...input, nightsMinor: 0 });
  const added = input.taxes.vatBps > 0 && !bare.vatIncluded;
  const before = totalMinor - bare.cityTaxMinor;
  const net = added
    ? Money.of(before, input.currency).multiply(10_000, 10_000 + input.taxes.vatBps, "half-up")
        .minor
    : before;
  const guess = Math.max(0, net - bare.feesMinor - bare.extrasMinor);
  return [guess - 1, guess, guess + 1]
    .filter((n) => n >= 0)
    .reduce(
      (best, n) =>
        Math.abs(whole(n) - totalMinor) < Math.abs(whole(best) - totalMinor) ? n : best,
      guess,
    );
}
