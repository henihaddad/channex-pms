import { LocalDate } from "../shared/local-date.js";
import { checkSellable } from "../operations/staff-booking.js";
import { atTheDoor, planPayments, type PaymentPlan } from "./payment-plans.js";
import type {
  Extra,
  GuaranteePolicy,
  Offer,
  PromoCode,
  PromoProblem,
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

/** Spec 10 §10.5 promo codes: percentage or amount within their validity, stay and usage constraints. */
export function promoDiscount(
  promo: PromoCode | null,
  offer: Pick<Offer, "roomMinor" | "nights" | "propertyId">,
  q: Pick<SearchQuery, "arrivalDate" | "departureDate">,
  nowIso: string,
): { discountMinor: number; problem: PromoProblem | null } {
  const no = (problem: PromoProblem) => ({ discountMinor: 0, problem });
  if (!promo) return { discountMinor: 0, problem: null };
  const today = nowIso.slice(0, 10);
  if (!promo.active) return no("unknown");
  if (promo.propertyId && promo.propertyId !== offer.propertyId) return no("other_place");
  if (promo.validFrom && today < promo.validFrom) return no("not_yet");
  if (promo.validTo && today > promo.validTo) return no("expired");
  if (promo.stayFrom && q.arrivalDate < promo.stayFrom) return no("dates");
  if (promo.stayTo && q.departureDate > promo.stayTo) return no("dates");
  if (promo.minNights && offer.nights < promo.minNights) return no("min_nights");
  if (promo.maxUses !== null && promo.uses >= promo.maxUses) return no("used_up");
  if (promo.singleUse && promo.uses >= 1) return no("used_up");
  const discount =
    promo.kind === "percent"
      ? Math.round((offer.roomMinor * promo.value) / 100)
      : Math.min(offer.roomMinor, promo.value);
  return { discountMinor: discount, problem: null };
}

/** What an extra costs for this party and stay: per stay, per night or per person. */
export function extraMinor(
  extra: Pick<Extra, "priceMinor" | "per">,
  stay: { nights: number; persons: number },
  quantity = 1,
): number {
  const units = extra.per === "night" ? stay.nights : extra.per === "person" ? stay.persons : 1;
  return extra.priceMinor * units * quantity;
}

/**
 * BE-1: the itemised quote; taxes and fees shown before payment, and what is due now. The payment
 * plan of this property's direct bookings decides that (spec 10 §10.4c); without one it is the
 * property's guarantee policy.
 */
export function quote(input: {
  offer: Offer;
  adults: number;
  children: number;
  extras: Array<{ extra: Extra; quantity: number }>;
  promo: PromoCode | null;
  taxes: TaxRules;
  guarantee: GuaranteePolicy;
  /** From `planFor`; null or left out when no plan covers a direct booking of this property. */
  plan?: QuotedPlan | null;
  /** Whether cards can be charged at all; the plan stands without, and is paid another way. */
  canCharge?: boolean;
  /** Whether a card can be kept and charged later. Without it everybody pays by a link. */
  canKeep?: boolean;
  nowIso: string;
  /** Today where the property is; the UTC day when it is not known. */
  today?: string;
  arrivalDate: string;
  departureDate: string;
}): Quote {
  const stay = { nights: input.offer.nights, persons: input.adults + input.children };
  const extras = input.extras.map(({ extra, quantity }) => ({
    id: extra.id,
    name: extra.name,
    quantity,
    amountMinor: extraMinor(extra, stay, quantity),
  }));
  const extrasMinor = extras.reduce((a, e) => a + e.amountMinor, 0);
  const { discountMinor } = promoDiscount(input.promo, input.offer, input, input.nowIso);
  const taxable = input.offer.roomMinor - discountMinor + extrasMinor;
  const vatMinor = Math.round((taxable * input.taxes.vatBps) / 10_000);
  const taxedNights =
    input.taxes.cityTaxMaxNights === null
      ? input.offer.nights
      : Math.min(input.offer.nights, input.taxes.cityTaxMaxNights);
  const cityTaxMinor = input.taxes.cityTaxPerPersonNightMinor * input.adults * taxedNights;
  const totalMinor = taxable + vatMinor + cityTaxMinor;
  const today = input.today ?? input.nowIso.slice(0, 10);
  const payment = quotePayment({
    plan: input.plan ?? null,
    guarantee: input.guarantee,
    totalMinor,
    currency: input.offer.currency,
    arrival: input.arrivalDate || today,
    today,
    canCharge: input.canCharge !== false,
    canKeep: input.canKeep === true,
  });
  return {
    currency: input.offer.currency,
    nights: input.offer.nights,
    roomMinor: input.offer.roomMinor,
    extrasMinor,
    extras,
    discountMinor,
    promoCode: discountMinor > 0 && input.promo ? input.promo.code : null,
    vatMinor,
    cityTaxMinor,
    totalMinor,
    ...payment,
  };
}

/** What a quote needs of a plan. */
export type QuotedPlan = Pick<
  PaymentPlan,
  "id" | "name" | "parts" | "keepCard" | "deposit" | "currency"
>;

/**
 * What a guest who books today is asked for, by a plan or, where none covers the booking, by the
 * property's own guarantee. The checkout and the example in the plan editor come from here, so what
 * a host sees while writing a plan is what a guest will read.
 */
export function quotePayment(i: {
  plan: QuotedPlan | null;
  guarantee: GuaranteePolicy;
  totalMinor: number;
  currency: string;
  arrival: string;
  /** The day of booking, where the property is. */
  today: string;
  canCharge: boolean;
  canKeep: boolean;
}): Required<
  Pick<Quote, "dueNowMinor" | "dueNowKind" | "plan" | "byHand" | "keepCard" | "deposit">
> {
  const { totalMinor, today, guarantee: g } = i;
  // amounts in another currency are not this price's: the guarantee decides then
  const terms = (i.plan?.currency ?? i.currency) === i.currency ? i.plan : null;
  const plan = planPayments({ ...i, plan: terms, bookedOn: today });
  const dated = plan.filter((p) => !atTheDoor(p.terms));
  const byHand = plan.length > 0 && !i.canCharge;
  const dueNowMinor =
    plan.length > 0
      ? dated.reduce((n, p) => n + (p.dueOn <= today && !byHand ? p.amountMinor : 0), 0)
      : g.kind === "prepay"
        ? totalMinor
        : g.kind === "deposit_fixed"
          ? Math.min(totalMinor, g.amountMinor)
          : g.kind === "deposit_percent"
            ? Math.round((totalMinor * g.percentBps) / 10_000)
            : 0;
  // kept for what is still to come, or as the guarantee where that is paid at the door
  const wanted = plan.length > 0 ? terms!.keepCard : g.kind === "card_on_file";
  const keepCard = wanted && i.canKeep && i.canCharge && dueNowMinor < totalMinor;
  return {
    dueNowMinor,
    dueNowKind:
      dueNowMinor > 0
        ? dueNowMinor >= totalMinor
          ? "prepay"
          : "deposit"
        : dated.length > 0
          ? "later"
          : keepCard
            ? "card_on_file"
            : "pay_at_property",
    plan,
    byHand,
    keepCard,
    deposit: terms?.deposit ?? null,
  };
}

/** BE-5: a hold lives 15 minutes by default and counts against availability while it does. */
export function holdExpiry(nowIso: string, minutes = 15): string {
  return new Date(Date.parse(nowIso) + minutes * 60_000).toISOString();
}

/** BE-7: an iCalendar file for the stay; times are property check-in/out, all-day otherwise. */
export function icsFor(b: {
  uid: string;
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
  const esc = (s: string) =>
    s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Channex PMS//Booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${b.uid}`,
    `DTSTAMP:${stamp(b.arrivalDate, "00:00")}Z`,
    `DTSTART:${stamp(b.arrivalDate, b.checkInTime)}`,
    `DTEND:${stamp(b.departureDate, b.checkOutTime)}`,
    `SUMMARY:${esc(`Stay at ${b.propertyTitle}`)}`,
    `LOCATION:${esc(b.address)}`,
    `DESCRIPTION:${esc(`Reference ${b.reference}. Manage your stay: ${b.portalUrl}`)}`,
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
