import type { RestrictionValues } from "../inventory/ari.js";
import { LocalDate } from "../shared/local-date.js";
import { checkSellable } from "../operations/staff-booking.js";
import type { DirectDiscount } from "../pricing/direct-discounts.js";
import type {
  Extra,
  GuaranteePolicy,
  Offer,
  PromoCode,
  Quote,
  QuoteDiscount,
  SearchQuery,
  SearchableRoomType,
  TaxRules,
} from "./types.js";

/** A night's price for this many people: the plan's own for the party, or the one for two. */
export function rateForParty(values: RestrictionValues, party: number): number | undefined {
  return values.rates?.[party] ?? values.rates?.[Math.min(party, 2)] ?? values.rate;
}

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
        const rate = rateForParty(c.values, party);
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

/**
 * Spec 10 §10.5 promo codes: percentage or amount within their validity, stay and usage
 * constraints. `today` is the day at the listing: a code is good until its last evening is over there.
 */
export function promoDiscount(
  promo: PromoCode | null,
  offer: Pick<Offer, "roomMinor" | "nights" | "propertyId">,
  q: Pick<SearchQuery, "arrivalDate" | "departureDate">,
  today: string,
): { discountMinor: number; reason: string | null } {
  if (!promo) return { discountMinor: 0, reason: null };
  if (!promo.active) return { discountMinor: 0, reason: "code is not active" };
  if (promo.propertyId && promo.propertyId !== offer.propertyId)
    return { discountMinor: 0, reason: "code is for another property" };
  if (promo.validFrom && today < promo.validFrom)
    return { discountMinor: 0, reason: "code not valid yet" };
  if (promo.validTo && today > promo.validTo) return { discountMinor: 0, reason: "code expired" };
  if (promo.stayFrom && q.arrivalDate < promo.stayFrom)
    return { discountMinor: 0, reason: "stay too early for this code" };
  if (promo.stayTo && q.departureDate > promo.stayTo)
    return { discountMinor: 0, reason: "stay too late for this code" };
  if (promo.minNights && offer.nights < promo.minNights)
    return { discountMinor: 0, reason: `code needs ${String(promo.minNights)} nights` };
  if (promo.maxUses !== null && promo.uses >= promo.maxUses)
    return { discountMinor: 0, reason: "code fully used" };
  if (promo.singleUse && promo.uses >= 1) return { discountMinor: 0, reason: "code already used" };
  const discount =
    promo.kind === "percent"
      ? Math.round((offer.roomMinor * promo.value) / 100)
      : Math.min(offer.roomMinor, promo.value);
  return { discountMinor: discount, reason: null };
}

/** What a direct discount takes off a room price, in minor units. */
export function directDiscountMinor(
  roomMinor: number,
  d: Pick<DirectDiscount, "bps"> | null,
): number {
  return d ? Math.round((roomMinor * d.bps) / 10_000) : 0;
}

/**
 * BE-12: a code and a direct discount never add up. The one that takes more off counts; when
 * they are equal the code stays unused, so a guest keeps a single-use code for another stay.
 */
export function countedDiscount(
  roomMinor: number,
  promo: { code: PromoCode | null; minor: number },
  direct: DirectDiscount | null,
): {
  minor: number;
  discount: QuoteDiscount | null;
  promoCode: string | null;
  promoBeaten: boolean;
} {
  const own = directDiscountMinor(roomMinor, direct);
  if (promo.code && promo.minor > own)
    return {
      minor: promo.minor,
      discount: {
        kind: "promo",
        bps: promo.code.kind === "percent" ? promo.code.value * 100 : null,
        threshold: null,
      },
      promoCode: promo.code.code,
      promoBeaten: false,
    };
  return {
    minor: own,
    discount:
      own > 0 && direct
        ? { kind: direct.kind, bps: direct.bps, threshold: direct.threshold }
        : null,
    promoCode: null,
    promoBeaten: promo.code !== null && promo.minor > 0 && own > 0,
  };
}

/** What an extra costs for a stay: once, for each night, or for each guest. */
export function extraAmount(
  extra: Pick<Extra, "per" | "priceMinor">,
  stay: { nights: number; persons: number },
  quantity = 1,
): number {
  const units = extra.per === "night" ? stay.nights : extra.per === "person" ? stay.persons : 1;
  return extra.priceMinor * Math.max(1, units) * quantity;
}

/** BE-1: the itemised quote; taxes and fees shown before payment, and what is due now under the guarantee policy. */
export function quote(input: {
  offer: Offer;
  adults: number;
  children: number;
  extras: Array<{ extra: Extra; quantity: number }>;
  promo: PromoCode | null;
  /** The discount this stay earns by being booked direct, if any (spec 10 §10.5a). */
  direct?: DirectDiscount | null;
  taxes: TaxRules;
  guarantee: GuaranteePolicy;
  /** The day at the listing. */
  today: string;
  arrivalDate: string;
  departureDate: string;
}): Quote {
  const persons = input.adults + input.children;
  const extras = input.extras.map(({ extra, quantity }) => ({
    id: extra.id,
    name: extra.name,
    quantity,
    amountMinor: extraAmount(extra, { nights: input.offer.nights, persons }, quantity),
  }));
  const extrasMinor = extras.reduce((a, e) => a + e.amountMinor, 0);
  const counted = countedDiscount(
    input.offer.roomMinor,
    {
      code: input.promo,
      minor: promoDiscount(input.promo, input.offer, input, input.today).discountMinor,
    },
    input.direct ?? null,
  );
  const discountMinor = counted.minor;
  const taxable = input.offer.roomMinor - discountMinor + extrasMinor;
  const vatMinor = Math.round((taxable * input.taxes.vatBps) / 10_000);
  const taxedNights =
    input.taxes.cityTaxMaxNights === null
      ? input.offer.nights
      : Math.min(input.offer.nights, input.taxes.cityTaxMaxNights);
  const cityTaxMinor = input.taxes.cityTaxPerPersonNightMinor * input.adults * taxedNights;
  const totalMinor = taxable + vatMinor + cityTaxMinor;
  const g = input.guarantee;
  const dueNow =
    g.kind === "prepay"
      ? totalMinor
      : g.kind === "deposit_fixed"
        ? Math.min(totalMinor, g.amountMinor)
        : g.kind === "deposit_percent"
          ? Math.round((totalMinor * g.percentBps) / 10_000)
          : 0;
  const label =
    g.kind === "prepay"
      ? "full prepayment"
      : g.kind === "deposit_fixed" || g.kind === "deposit_percent"
        ? "deposit"
        : g.kind === "card_on_file"
          ? "card held as guarantee, nothing charged now"
          : "pay at the property";
  return {
    currency: input.offer.currency,
    nights: input.offer.nights,
    nightly: input.offer.nightly,
    roomMinor: input.offer.roomMinor,
    extrasMinor,
    extras,
    discountMinor,
    promoCode: counted.promoCode,
    discount: counted.discount,
    promoBeaten: counted.promoBeaten,
    vatMinor,
    cityTaxMinor,
    totalMinor,
    dueNowMinor: dueNow,
    due: g.kind === "deposit_fixed" || g.kind === "deposit_percent" ? "deposit" : g.kind,
    dueNowLabel: label,
  };
}

/** BE-5: a hold lives 15 minutes by default and counts against availability while it does. */
export function holdExpiry(nowIso: string, minutes = 15): string {
  return new Date(Date.parse(nowIso) + minutes * 60_000).toISOString();
}

export function activeHoldsByDate(
  holds: ReadonlyArray<{
    roomTypeId: string;
    arrivalDate: string;
    departureDate: string;
    rooms: number;
    expiresAt: string;
    state: string;
  }>,
  roomTypeId: string,
  nowIso: string,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of holds) {
    if (h.roomTypeId !== roomTypeId || h.state !== "held" || h.expiresAt <= nowIso) continue;
    for (
      let d = LocalDate.parse(h.arrivalDate);
      d.isBefore(LocalDate.parse(h.departureDate));
      d = d.plusDays(1)
    )
      out.set(d.toString(), (out.get(d.toString()) ?? 0) + h.rooms);
  }
  return out;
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

/** The longest stay the calendar looks for: a guest who wants more types the dates. */
const LONGEST = 60;

/**
 * Where a stay that begins on this day can end (spec 10 §10.3, BE-2): every day of departure for
 * which the search has an offer, nearest first. The nights have to be loaded that far; what lies
 * behind them counts as closed.
 */
export function departureDays(
  roomTypes: readonly SearchableRoomType[],
  arrivalDate: string,
  party: { adults: number; children: number },
  most = Number.POSITIVE_INFINITY,
): string[] {
  const arrival = LocalDate.parse(arrivalDate);
  const guests = party.adults + party.children;
  const out: string[] = [];
  for (let nights = 1; nights <= LONGEST && out.length < most; nights++) {
    const last = arrival.plusDays(nights - 1).toString();
    // a night nobody can sleep in ends it: every longer stay has that night in it
    if ((nightlyPrices(roomTypes, [last], guests).get(last) ?? null) === null) break;
    const departureDate = arrival.plusDays(nights).toString();
    if (searchOffers("", roomTypes, { arrivalDate, departureDate, ...party }).length > 0)
      out.push(departureDate);
  }
  return out;
}

/**
 * The days a stay can begin on. A free night is not enough: two free nights in a home with a
 * minimum of four, or a day closed to arrivals, cannot be pressed on the booking site's calendar.
 */
export function arrivalDays(
  roomTypes: readonly SearchableRoomType[],
  dates: readonly string[],
  party: { adults: number; children: number },
): Set<string> {
  return new Set(dates.filter((d) => departureDays(roomTypes, d, party, 1).length > 0));
}

/**
 * For a guest whose dates are gone: the nearest stay of the same length before them and the
 * nearest one after them, as far as the nights were loaded.
 */
export function nearestStays(
  roomTypes: readonly SearchableRoomType[],
  wish: SearchQuery,
  from: string,
  within = 45,
): Array<{ arrivalDate: string; departureDate: string }> {
  const wished = LocalDate.parse(wish.arrivalDate);
  const nights = wished.daysUntil(LocalDate.parse(wish.departureDate));
  if (nights < 1) return [];
  const first = (sign: 1 | -1) => {
    for (let days = 1; days <= within; days++) {
      const arrival = wished.plusDays(sign * days);
      const arrivalDate = arrival.toString();
      if (arrivalDate < from) return null;
      const departureDate = arrival.plusDays(nights).toString();
      const offers = searchOffers("", roomTypes, { ...wish, arrivalDate, departureDate });
      if (offers.length > 0) return { arrivalDate, departureDate };
    }
    return null;
  };
  return [first(-1), first(1)].filter((s) => s !== null);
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
