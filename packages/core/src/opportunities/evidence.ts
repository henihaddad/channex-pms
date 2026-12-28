import type { NightShare } from "./listing.js";

/** Fifty-two weeks: the same weekday a year ago. */
export const YEAR_DAYS = 364;
/** A week and a half each way: three weekends, or three times the midweek nights. */
export const LAST_YEAR_SPREAD = 10;
/** Fewer sales than this say nothing about a price. */
const ENOUGH_SALES = 4;

/**
 * What the nights around the same date sold for a year ago, weekends against weekends: the middle
 * price, or null when too few were sold to say. `sold` is keyed by the days between today and the
 * night's date this year, so a night sold 364 days before today sits at 0.
 */
export function sameNightsLastYear(
  sold: ReadonlyMap<number, number>,
  isWeekend: (index: number) => boolean,
): (index: number) => number | null {
  return (index) => {
    const prices: number[] = [];
    for (let k = index - LAST_YEAR_SPREAD; k <= index + LAST_YEAR_SPREAD; k++) {
      const price = sold.get(k);
      if (price !== undefined && isWeekend(k) === isWeekend(index)) prices.push(price);
    }
    if (prices.length < ENOUGH_SALES) return null;
    prices.sort((a, b) => a - b);
    return prices[Math.floor((prices.length - 1) / 2)]!;
  };
}

/** A share of two or three rooms jumps by a third with one booking. */
const ENOUGH_ROOMS = 5;

/**
 * How full it is around a night: the organization's own listings in the city when there are
 * enough of them, else the property itself. Whole percent, or null when both are too small.
 */
export function crowdAround(
  city: NightShare | undefined,
  property: NightShare | undefined,
): { bookedPct: number; around: "city" | "property" } | null {
  for (const [share, around] of [
    [city, "city"],
    [property, "property"],
  ] as const)
    if (share && share.available >= ENOUGH_ROOMS)
      return {
        bookedPct: Math.floor((Math.min(share.sold, share.available) * 100) / share.available),
        around,
      };
  return null;
}

/** Bookings made in the last week before arrival; fewer than this and one guest decides. */
const ENOUGH_LATE = 8;

/** How long late guests stay: the listing's own guests when there are enough, else everybody's. */
export function lateStayOf(
  own: { nights: number; bookings: number } | undefined,
  all: { nights: number; bookings: number } | undefined,
): number | null {
  for (const s of [own, all]) if (s && s.bookings >= ENOUGH_LATE) return Math.max(s.nights, 1);
  return null;
}
