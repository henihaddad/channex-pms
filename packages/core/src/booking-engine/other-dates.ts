import { LocalDate } from "../shared/local-date.js";
import { searchOffers } from "./search.js";
import type { Offer, SearchableRoomType, SearchQuery } from "./types.js";

/** What is wrong with the dates a guest's form or link asks for. */
export type DatesProblem = "one_date" | "order" | "past";

export interface AskedDates {
  /** Two days in order, the first of them not gone: what can be looked for. */
  dates: { arrivalDate: string; departureDate: string } | null;
  problem: DatesProblem | null;
}

const readDay = (text: string | undefined): LocalDate | null => {
  try {
    return text ? LocalDate.parse(text) : null;
  } catch {
    // a link cut short or typed over is a link without dates, never an error page
    return null;
  }
};

/** The dates of a search as a guest gives them, `today` being the day at the place. */
export function askedDates(
  arrival: string | undefined,
  departure: string | undefined,
  today: string,
): AskedDates {
  const from = readDay(arrival);
  const to = readDay(departure);
  if (!from && !to) return { dates: null, problem: null };
  if (!from || !to) return { dates: null, problem: "one_date" };
  if (!from.isBefore(to)) return { dates: null, problem: "order" };
  if (from.isBefore(LocalDate.parse(today))) return { dates: null, problem: "past" };
  return { dates: { arrivalDate: from.toString(), departureDate: to.toString() }, problem: null };
}

/** How far around the dates asked for a guest is offered something else. */
export const OTHER_DATES_WITHIN = 21;
/** A stay is stretched by a few nights to reach a minimum, not into another holiday. */
const MORE_NIGHTS = 4;
/** Longer stays are not cut up: nobody who asks for two months wants "the longest part". */
const CUT_UP_TO = 30;

export interface OtherStay {
  /** How it differs from what was asked for. */
  how: "longer" | "shorter" | "earlier" | "later";
  arrivalDate: string;
  departureDate: string;
  offer: Offer;
}

type Stay = [arrival: LocalDate, departure: LocalDate];

/** Every shorter stay inside the one asked for, the longest first, then the one that starts first. */
function* partsOf(from: LocalDate, nights: number): Generator<Stay> {
  if (nights > CUT_UP_TO) return;
  for (let length = nights - 1; length >= 1; length--)
    for (let start = 0; start + length <= nights; start++)
      yield [from.plusDays(start), from.plusDays(start + length)];
}

/**
 * What can be booked when the dates asked for cannot: a night or a few more where the minimum
 * stay was the obstacle, the longest free part of the dates, and the nearest stay of the same
 * length before and after. One of each, so that a guest compares different things. `roomTypes`
 * must cover `OTHER_DATES_WITHIN` days on both sides.
 */
export function otherStays(
  propertyId: string,
  roomTypes: readonly SearchableRoomType[],
  q: SearchQuery,
  today: string,
): OtherStay[] {
  const from = LocalDate.parse(q.arrivalDate);
  const to = LocalDate.parse(q.departureDate);
  const first = LocalDate.parse(today);
  const days = Array.from({ length: OTHER_DATES_WITHIN }, (_, i) => i + 1);
  const nearest = (how: OtherStay["how"], stays: Iterable<Stay>): OtherStay[] => {
    for (const [arrival, departure] of stays) {
      if (arrival.isBefore(first)) continue;
      const dates = { arrivalDate: arrival.toString(), departureDate: departure.toString() };
      const [offer] = searchOffers(propertyId, roomTypes, { ...q, ...dates });
      if (offer) return [{ how, ...dates, offer }];
    }
    return [];
  };
  return [
    ...nearest(
      "longer",
      days.slice(0, MORE_NIGHTS).map((n): Stay => [from, to.plusDays(n)]),
    ),
    ...nearest("shorter", partsOf(from, from.daysUntil(to))),
    ...nearest(
      "earlier",
      days.map((n): Stay => [from.minusDays(n), to.minusDays(n)]),
    ),
    ...nearest(
      "later",
      days.map((n): Stay => [from.plusDays(n), to.plusDays(n)]),
    ),
  ];
}
