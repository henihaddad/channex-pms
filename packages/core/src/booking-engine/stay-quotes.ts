import { localToInstant } from "../operations/routing.js";
import { spreadTotal } from "../reservations/front-office.js";
import { dayIn, LocalDate } from "../shared/local-date.js";
import { quote as itemise, rateForParty } from "./search.js";
import type { Extra, GuaranteePolicy, Quote, SearchableRoomType, TaxRules } from "./types.js";
import { byCharacter } from "../shared/text.js";

/**
 * A quote for one guest (spec 10 §10.5b): the host's own price for a stay, with what is included,
 * what is paid at once and until when it is good. The booking site's price and rules are the
 * starting point, never the limit; only a night that is taken cannot be offered.
 */

/** What keeps the booking site from selling a stay. A host may offer it all the same, save `taken`. */
export interface SiteRefusal {
  code: "taken" | "price" | "guests" | "min_stay" | "max_stay" | "arrival" | "departure" | "closed";
  /** The nights or the people that the rule asks for. */
  n?: number;
}

/** A stay as the booking site sees it: what each night costs, and why it would not be sold there. */
export interface SiteStay {
  nights: number;
  /** Every night of the stay; one without a price of its own costs what the others do. */
  nightly: Record<string, number>;
  /** Whether every night has a room left. */
  free: boolean;
  refusals: SiteRefusal[];
}

type Plan = SearchableRoomType["ratePlans"][number];

export function siteStay(
  room: Pick<SearchableRoomType, "maxOccupancy" | "availability">,
  plan: Pick<Plan, "cells"> | null,
  stay: { arrivalDate: string; departureDate: string; adults: number; children: number },
): SiteStay {
  const arrival = LocalDate.parse(stay.arrivalDate);
  const departure = LocalDate.parse(stay.departureDate);
  const nights = Math.max(0, arrival.daysUntil(departure));
  const party = stay.adults + stay.children;
  const cells = new Map((plan?.cells ?? []).map((c) => [c.date, c.values]));
  const priced = new Map<string, number>();
  const days: string[] = [];
  let free = nights > 0;
  let closed = false;
  let minStay = 0;
  let maxStay = Number.POSITIVE_INFINITY;
  for (let d = arrival; d.isBefore(departure); d = d.plusDays(1)) {
    const day = d.toString();
    const v = cells.get(day);
    days.push(day);
    if ((room.availability.get(day) ?? 0) < 1) free = false;
    const rate = v ? rateForParty(v, party) : undefined;
    if (rate !== undefined) priced.set(day, rate);
    closed ||= v?.stopSell === true;
    minStay = Math.max(minStay, v?.minStayThrough ?? 0);
    if (v?.maxStay) maxStay = Math.min(maxStay, v.maxStay);
  }
  const first = cells.get(stay.arrivalDate);
  const last = nights > 0 ? cells.get(departure.minusDays(1).toString()) : undefined;
  minStay = Math.max(minStay, first?.minStay ?? 0, first?.minStayArrival ?? 0);
  const refusals: SiteRefusal[] = [];
  if (!free) refusals.push({ code: "taken" });
  if (priced.size < nights) refusals.push({ code: "price" });
  if (party > room.maxOccupancy) refusals.push({ code: "guests", n: room.maxOccupancy });
  if (minStay > nights) refusals.push({ code: "min_stay", n: minStay });
  if (maxStay < nights) refusals.push({ code: "max_stay", n: maxStay });
  if (first?.closedToArrival) refusals.push({ code: "arrival" });
  if (last?.closedToDeparture) refusals.push({ code: "departure" });
  if (closed) refusals.push({ code: "closed" });
  const known = [...priced.values()];
  const usual = known.length > 0 ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : 0;
  return {
    nights,
    nightly: Object.fromEntries(days.map((d) => [d, priced.get(d) ?? usual])),
    free,
    refusals,
  };
}

/** Something of the listing's extras that the price includes; `free` ones are named and cost nothing. */
export interface StayQuoteExtra {
  id: string;
  quantity: number;
  free: boolean;
}

/** What the guest pays when they say yes: what the listing always asks for, or the host's choice. */
export type PayNow = "listing" | "nothing" | "all" | { percentBps: number };

export function guaranteeFor(payNow: PayNow, listing: GuaranteePolicy): GuaranteePolicy {
  if (payNow === "listing") return listing;
  if (payNow === "nothing") return { kind: "pay_at_property" };
  if (payNow === "all") return { kind: "prepay" };
  return { kind: "deposit_percent", percentBps: payNow.percentBps };
}

/**
 * The host's price for the nights, itemised the way every price here is: extras (`free` ones cost
 * nothing and are named), taxes, the total, what is due now. The nights keep their share of the
 * price, so that owners and reports see what each of them earned.
 */
export function stayQuote(input: {
  currency: string;
  /** What the nights cost on the booking site, for the shares. */
  nightly: Readonly<Record<string, number>>;
  nightsMinor: number;
  adults: number;
  children: number;
  extras: ReadonlyArray<{ extra: Extra; quantity: number; free: boolean }>;
  taxes: TaxRules;
  guarantee: GuaranteePolicy;
}): Quote {
  const nightly = spreadTotal(input.nightly, input.nightsMinor);
  const days = Object.keys(nightly).sort(byCharacter);
  return itemise({
    offer: {
      propertyId: "",
      roomTypeId: "",
      roomTypeTitle: "",
      ratePlanId: "",
      ratePlanTitle: "",
      currency: input.currency,
      nights: days.length,
      nightly,
      roomMinor: input.nightsMinor,
      available: 1,
      directOnly: false,
      mealPlan: null,
    },
    adults: input.adults,
    children: input.children,
    extras: input.extras.map(({ extra, quantity, free }) => ({
      extra: free ? { ...extra, priceMinor: 0 } : extra,
      quantity,
    })),
    promo: null,
    taxes: input.taxes,
    guarantee: input.guarantee,
    // no code and no dated discount: neither the hour nor the days ahead change anything
    nowIso: "",
    arrivalDate: "",
    departureDate: "",
  });
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * A quote is good until the end of a day at the listing, because people keep a day in mind and not
 * an hour: today (0), or so many days from now, and never past the day of arrival.
 */
export function goodUntil(
  nowIso: string,
  days: number,
  stay: { arrivalDate: string; timezone: string },
): string {
  const last = LocalDate.parse(dayIn(nowIso, stay.timezone)).plusDays(days);
  const arrival = LocalDate.parse(stay.arrivalDate);
  const end = last.isAfter(arrival) ? arrival : last;
  return new Date(localToInstant(end.toString(), "23:59", stay.timezone)).toISOString();
}

export type StayQuoteState = "open" | "accepted" | "withdrawn";
/** `ended`: the time is up. `gone`: somebody else has the nights, because they were not kept free. */
export type StayQuoteStanding = StayQuoteState | "ended" | "gone";

export function quoteStanding(
  q: { state: StayQuoteState; validUntil: string },
  free: boolean,
  nowIso: string,
): StayQuoteStanding {
  if (q.state !== "open") return q.state;
  if (Date.parse(q.validUntil) <= Date.parse(nowIso)) return "ended";
  return free ? "open" : "gone";
}

/**
 * Whether the guest is reminded now: once, in the last day, and only when there was time to think
 * and there still is. A quote that is good for a day alone needs no reminder.
 */
export function quoteReminderDue(
  q: { validUntil: string; sentAt: string | null; remindedAt: string | null; remind: boolean },
  nowIso: string,
): boolean {
  if (!q.remind || q.remindedAt || !q.sentAt) return false;
  const now = Date.parse(nowIso);
  const left = Date.parse(q.validUntil) - now;
  return left > 3 * HOUR && left <= DAY && now - Date.parse(q.sentAt) >= DAY;
}
