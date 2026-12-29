import { LocalDate } from "../shared/local-date.js";
import { checkSellable } from "../operations/staff-booking.js";
import type { PricingDiscounts } from "../pricing/defaults.js";
import { rulesOf, type PaymentPlan } from "./payment-plans.js";
import { planPayments } from "./payment-rules.js";
import { priceStay, shareOf, type ChosenExtra, type StayFee } from "./stay-price.js";
import type {
  GuaranteePolicy,
  Offer,
  PromoCode,
  Quote,
  SearchQuery,
  SearchableRoomType,
  TaxRules,
} from "./types.js";

/**
 * BE-2/BE-4: search reads our own ARI. A room type × rate plan is offered only
 * when every night has a rate, no night is stop-sold, CTA/CTD and min/max stay
 * hold, and every night has at least one room left after bookings, blocks and
 * holds. Occupancy pricing uses the plan's per-occupancy rate when it has one.
 */
export function searchOffers(
  propertyId: string,
  roomTypes: readonly SearchableRoomType[],
  q: SearchQuery,
): Offer[] {
  const party = q.adults + q.children;
  const out: Offer[] = [];
  const arrival = LocalDate.parse(q.arrivalDate);
  const departure = LocalDate.parse(q.departureDate);
  if (!arrival.isBefore(departure)) return out;
  const nights = arrival.daysUntil(departure);
  for (const rt of roomTypes) {
    if (party > rt.maxOccupancy) continue;
    let available = Number.POSITIVE_INFINITY;
    for (let d = arrival; d.isBefore(departure); d = d.plusDays(1))
      available = Math.min(available, rt.availability.get(d.toString()) ?? 0);
    if (!Number.isFinite(available) || available < 1) continue;
    for (const rp of rt.ratePlans) {
      const priced = rp.cells.map((c) => {
        const rate = c.values.rates?.[party] ?? c.values.rates?.[Math.min(party, 2)];
        return rate === undefined ? c : { ...c, values: { ...c.values, rate } };
      });
      const check = checkSellable({
        arrivalDate: q.arrivalDate,
        departureDate: q.departureDate,
        rateCells: priced,
        availability: rt.availability,
      });
      if (!check.ok) continue;
      out.push({
        propertyId,
        roomTypeId: rt.roomTypeId,
        roomTypeTitle: rt.title,
        ratePlanId: rp.ratePlanId,
        ratePlanTitle: rp.title,
        currency: rp.currency,
        nights,
        nightly: check.nightly,
        roomMinor: check.totalMinor,
        available,
        directOnly: rp.directOnly,
        mealPlan: rp.mealPlan,
      });
    }
  }
  return out.sort(
    (a, b) =>
      a.roomMinor - b.roomMinor ||
      a.roomTypeTitle.localeCompare(b.roomTypeTitle) ||
      a.ratePlanTitle.localeCompare(b.ratePlanTitle),
  );
}

/** Why a guest's code takes nothing off this stay; `minNights` names the length it needs. */
export type PromoProblem =
  | { kind: "unknown" | "other_property" | "not_yet" | "expired" | "used_up" }
  | { kind: "stay_too_early"; from: string }
  | { kind: "stay_too_late"; to: string }
  | { kind: "too_short"; minNights: number };

/**
 * Spec 10 §10.5 promo codes: percentage or amount within their validity, stay and usage
 * constraints. `today` is the day at the place: a code is good until its last evening is over there.
 */
export function promoDiscount(
  promo: PromoCode | null,
  offer: Pick<Offer, "roomMinor" | "nights" | "propertyId">,
  q: Pick<SearchQuery, "arrivalDate" | "departureDate">,
  today: string,
): { discountMinor: number; problem: PromoProblem | null } {
  const no = (problem: PromoProblem | null) => ({ discountMinor: 0, problem });
  if (!promo) return no(null);
  if (!promo.active) return no({ kind: "unknown" });
  if (promo.propertyId && promo.propertyId !== offer.propertyId)
    return no({ kind: "other_property" });
  if (promo.validFrom && today < promo.validFrom) return no({ kind: "not_yet" });
  if (promo.validTo && today > promo.validTo) return no({ kind: "expired" });
  if (promo.stayFrom && q.arrivalDate < promo.stayFrom)
    return no({ kind: "stay_too_early", from: promo.stayFrom });
  if (promo.stayTo && q.departureDate > promo.stayTo)
    return no({ kind: "stay_too_late", to: promo.stayTo });
  if (promo.minNights && offer.nights < promo.minNights)
    return no({ kind: "too_short", minNights: promo.minNights });
  if (
    (promo.maxUses !== null && promo.uses >= promo.maxUses) ||
    (promo.singleUse && promo.uses > 0)
  )
    return no({ kind: "used_up" });
  const discount =
    promo.kind === "percent"
      ? Math.round((offer.roomMinor * promo.value) / 100)
      : Math.min(offer.roomMinor, promo.value);
  return { discountMinor: discount, problem: null };
}

/** The guarantee policy's own share of the total, taken when the guest books (spec 10 §10.4). */
export function guaranteeMinor(g: GuaranteePolicy, totalMinor: number, currency: string): number {
  if (g.kind === "prepay") return totalMinor;
  if (g.kind === "deposit_fixed") return Math.min(totalMinor, g.amountMinor);
  if (g.kind === "deposit_percent") return shareOf(totalMinor, g.percentBps, currency);
  return 0;
}

export interface QuoteInput {
  offer: Offer;
  adults: number;
  children: number;
  pets?: number;
  extras: ChosenExtra[];
  promo: PromoCode | null;
  taxes: TaxRules;
  guarantee: GuaranteePolicy;
  /** The property's fees and stay discounts; none unless given. */
  fees?: readonly StayFee[];
  discounts?: PricingDiscounts | null;
  /** The payment plan that covers a direct booking here (`planFor`); without one the guarantee decides. */
  plan?: QuotedPlan | null;
  /** Whether a card can be charged at all; a plan stands without, and is paid another way. */
  canCharge?: boolean;
  /** The property's own day, which a code, a stay's lead time and its first instalment count from. */
  bookedOn: string;
  arrivalDate: string;
  departureDate: string;
}

/** What a quote needs of a plan. */
export type QuotedPlan = Pick<PaymentPlan, "name" | "parts" | "keepCard" | "deposit" | "currency">;

/** When a stay is paid, and with what: the part of a quote that a plan or the guarantee decides. */
export type QuotedPayment = Pick<
  Quote,
  "dueNowMinor" | "dueNow" | "byHandMinor" | "later" | "onSiteMinor" | "keepCard" | "deposit"
>;

/**
 * What a guest who books today is asked for (spec 10 §10.4c): by the plan that covers the stay or,
 * where none asks for a payment, by the property's own guarantee; never by both. The checkout and
 * the example in the plan editor come from here, so what a host sees while writing a plan is what
 * a guest will read.
 */
export function quotePayment(i: {
  plan: QuotedPlan | null;
  guarantee: GuaranteePolicy;
  totalMinor: number;
  currency: string;
  arrival: string;
  /** The day of booking, where the property is. */
  bookedOn: string;
  canCharge: boolean;
}): QuotedPayment {
  const { totalMinor, currency, guarantee } = i;
  // amounts in another currency are not this price's
  const agreed = (i.plan?.currency ?? currency) === currency ? i.plan : null;
  const plan = agreed && agreed.parts.length > 0 ? agreed : null;
  const parts = planPayments({ ...i, rules: rulesOf(plan) });
  const later = parts.filter((p) => p.dueOn > i.bookedOn);
  const sum = (of: ReadonlyArray<{ amountMinor: number }>) =>
    of.reduce((n, p) => n + p.amountMinor, 0);
  const askedMinor = plan
    ? sum(parts) - sum(later)
    : guaranteeMinor(guarantee, totalMinor, currency);
  const byHandMinor = plan && !i.canCharge ? askedMinor : 0;
  const dueNowMinor = askedMinor - byHandMinor;
  const keepCard =
    (plan ? plan.keepCard : guarantee.kind === "card_on_file") &&
    i.canCharge &&
    dueNowMinor < totalMinor;
  return {
    dueNowMinor,
    dueNow:
      dueNowMinor > 0
        ? dueNowMinor < totalMinor
          ? "part"
          : "full"
        : keepCard && later.length === 0
          ? "card_on_file"
          : "pay_at_property",
    byHandMinor,
    later: later.map(({ dueOn, amountMinor }) => ({ dueOn, amountMinor })),
    onSiteMinor: totalMinor - askedMinor - sum(later),
    keepCard,
    deposit: agreed?.deposit ?? null,
  };
}

/**
 * BE-1: the itemised quote. Fees, discount and taxes are shown before payment, with what is
 * due now, what is taken later and the damage deposit.
 */
export function quote(input: QuoteInput): Quote {
  const { currency } = input.offer;
  const { bookedOn } = input;
  const worth = promoDiscount(input.promo, input.offer, input, bookedOn);
  const price = priceStay({
    currency,
    roomMinor: input.offer.roomMinor,
    nights: input.offer.nights,
    party: { adults: input.adults, children: input.children, pets: input.pets ?? 0 },
    arrivalDate: input.arrivalDate,
    bookedOn,
    fees: input.fees ?? [],
    discounts: input.discounts ?? null,
    code: input.promo && {
      code: input.promo.code,
      amountMinor: worth.discountMinor,
      bps: input.promo.kind === "percent" ? input.promo.value * 100 : null,
    },
    extras: input.extras,
    taxes: input.taxes,
  });
  const { discount } = price;
  return {
    currency,
    nights: input.offer.nights,
    roomMinor: price.roomMinor,
    nightly: input.offer.nightly,
    fees: price.fees,
    feesMinor: price.feesMinor,
    extrasMinor: price.extrasMinor,
    extras: price.extras,
    discountMinor: discount?.amountMinor ?? 0,
    discount,
    codeBeaten: price.codeBeaten,
    codeProblem: worth.problem,
    promoCode: discount?.kind === "code" ? discount.code : null,
    vatMinor: price.vatMinor,
    vatIncluded: price.vatIncluded,
    cityTaxMinor: price.cityTaxMinor,
    totalMinor: price.totalMinor,
    ...quotePayment({
      plan: input.plan ?? null,
      guarantee: input.guarantee,
      totalMinor: price.totalMinor,
      currency,
      arrival: input.arrivalDate,
      bookedOn,
      canCharge: input.canCharge ?? true,
    }),
  };
}

/**
 * A quote as stored with a hold. A hold made just before an upgrade has none of the newer
 * fields; it is completed here rather than failing under a guest who is paying.
 */
export function readQuote(raw: unknown): Quote {
  const q = (raw ?? {}) as Partial<Quote> & { totalMinor?: number };
  const totalMinor = q.totalMinor ?? 0;
  const dueNowMinor = q.dueNowMinor ?? 0;
  const discountMinor = q.discountMinor ?? 0;
  const later = q.later ?? [];
  return {
    currency: q.currency ?? "EUR",
    nights: q.nights ?? 1,
    roomMinor: q.roomMinor ?? 0,
    nightly: q.nightly ?? null,
    fees: q.fees ?? [],
    feesMinor: q.feesMinor ?? 0,
    extrasMinor: q.extrasMinor ?? 0,
    extras: q.extras ?? [],
    discountMinor,
    discount:
      q.discount ??
      (discountMinor > 0
        ? { kind: "code", bps: null, code: q.promoCode ?? null, amountMinor: discountMinor }
        : null),
    codeBeaten: q.codeBeaten ?? false,
    codeProblem: q.codeProblem ?? null,
    promoCode: q.promoCode ?? null,
    vatMinor: q.vatMinor ?? 0,
    vatIncluded: q.vatIncluded ?? false,
    cityTaxMinor: q.cityTaxMinor ?? 0,
    totalMinor,
    dueNowMinor,
    dueNow:
      q.dueNow ??
      (dueNowMinor === 0 ? "pay_at_property" : dueNowMinor < totalMinor ? "part" : "full"),
    byHandMinor: q.byHandMinor ?? 0,
    later,
    onSiteMinor: q.onSiteMinor ?? totalMinor - dueNowMinor,
    keepCard: q.keepCard ?? (later.length > 0 || q.dueNow === "card_on_file"),
    deposit: q.deposit ?? null,
  };
}

/** BE-5: a hold lives 15 minutes by default and counts against availability while it does. */
export function holdExpiry(nowIso: string, minutes = 15): string {
  return new Date(Date.parse(nowIso) + minutes * 60_000).toISOString();
}

/**
 * BE-7: an iCalendar file for the stay, with the property's check-in and check-out hours. It holds
 * names, a reference and a link and no sentence, so it reads the same in every language. Each
 * booking is one entry wherever the guest got it from, and a later `now` replaces the one they
 * have: their calendar follows when the dates change.
 */
export function icsFor(b: {
  bookingId: string;
  /** When this version was written, as an instant. */
  now: string;
  propertyTitle: string;
  address: string;
  arrivalDate: string;
  departureDate: string;
  checkInTime: string;
  checkOutTime: string;
  reference: string;
  portalUrl: string;
}): string {
  const stamp = (d: string, t: string) => `${d.replace(/-/g, "")}T${t.replace(":", "")}00`;
  const written = new Date(b.now);
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Channex PMS//Booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${b.bookingId}@channex-pms`,
    `DTSTAMP:${written.toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `SEQUENCE:${String(Math.floor(written.getTime() / 60_000))}`,
    `DTSTART:${stamp(b.arrivalDate, b.checkInTime)}`,
    `DTEND:${stamp(b.departureDate, b.checkOutTime)}`,
    `SUMMARY:${esc(b.propertyTitle)}`,
    `LOCATION:${esc(b.address)}`,
    `DESCRIPTION:${esc(`${b.reference}\n${b.portalUrl}`)}`,
    `URL:${b.portalUrl}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/** Access-code reveal window (spec 10 §10.6): the configured hours before arrival, until departure. */
export function accessRevealOpen(
  nowIso: string,
  validFromIso: string | null,
  validToIso: string | null,
  revealHours: number,
): boolean {
  if (!validFromIso) return false;
  const opens = Date.parse(validFromIso) - revealHours * 3_600_000;
  const closes = validToIso ? Date.parse(validToIso) : Number.POSITIVE_INFINITY;
  const now = Date.parse(nowIso);
  return now >= opens && now <= closes;
}

/**
 * The booking site's "prices by night" (spec 10 §10.3): for each night, the lowest
 * rate a party of this size could book that night, or null when the night is taken,
 * stop-sold, unpriced or too small for the party. A night, not a stay: stay rules
 * (min/max stay, CTA/CTD) are the search's job once dates are picked.
 */
export function nightlyPrices(
  roomTypes: readonly SearchableRoomType[],
  dates: readonly string[],
  party: number,
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const date of dates) {
    let best: number | null = null;
    for (const rt of roomTypes) {
      if (party > rt.maxOccupancy || (rt.availability.get(date) ?? 0) < 1) continue;
      for (const rp of rt.ratePlans) {
        const cell = rp.cells.find((c) => c.date === date);
        if (!cell || cell.values.stopSell) continue;
        const rate =
          cell.values.rates?.[party] ?? cell.values.rates?.[Math.min(party, 2)] ?? cell.values.rate;
        if (rate === undefined) continue;
        if (best === null || rate < best) best = rate;
      }
    }
    out.set(date, best);
  }
  return out;
}
