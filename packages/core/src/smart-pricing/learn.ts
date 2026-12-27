import { LocalDate } from "../shared/local-date.js";
import { roundPrice, MAX_SHAPE_BPS, MIN_SHAPE_BPS, NEUTRAL_BPS } from "./settings.js";

/** One priced night: what it sold for, or what the calendar asks. */
export interface PricePoint {
  date: string;
  minor: number;
}

export interface LearnedSettings {
  baseMinor: number;
  minMinor: number;
  maxMinor: number;
  monthBps: number[];
  weekdayBps: number[];
  /** Where the numbers come from, so the page can say so. */
  source: "bookings" | "calendar";
  nights: number;
  /** Months with enough nights to read a season from. */
  months: number;
}

/** Fewer sold nights than this in a month say more about luck than about the season. */
const MIN_MONTH_NIGHTS = 5;
const MIN_SOLD_NIGHTS = 40;
/** A weekday or month within this of the rest is not worth a rule of its own. */
const FLAT_BPS = 300;

const median = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};
const ratio = (a: number, b: number): number =>
  Math.min(MAX_SHAPE_BPS, Math.max(MIN_SHAPE_BPS, Math.round((a * 100) / b) * 100));
const flatten = (bps: number): number =>
  Math.abs(bps - NEUTRAL_BPS) < FLAT_BPS ? NEUTRAL_BPS : bps;
const weekend = (iso: string): boolean => {
  const d = LocalDate.parse(iso).dayOfWeek;
  return d === 5 || d === 6;
};

/**
 * Read a first set of numbers from prices the manager already uses, so turning smart pricing
 * on starts from today's prices instead of an empty form. Sold nights speak louder than asked
 * prices, but a month that sold too little falls back to what the calendar asks.
 */
export function learnSettings(input: {
  sold: readonly PricePoint[];
  calendar: readonly PricePoint[];
  currency: string;
}): LearnedSettings | null {
  const sold = input.sold.filter((p) => p.minor > 0);
  const calendar = input.calendar.filter((p) => p.minor > 0);
  const useSold = sold.length >= MIN_SOLD_NIGHTS;
  const main = useSold ? sold : calendar;
  if (main.length === 0) return null;

  const month = (iso: string): number => LocalDate.parse(iso).month;
  const nightsOf = (list: readonly PricePoint[], m: number): PricePoint[] =>
    list.filter((p) => month(p.date) === m && !weekend(p.date));
  const byMonth: Array<number | null> = [];
  let months = 0;
  for (let m = 1; m <= 12; m++) {
    const own = nightsOf(main, m);
    const fallback = nightsOf(calendar, m);
    const list = own.length >= MIN_MONTH_NIGHTS ? own : fallback;
    if (own.length >= MIN_MONTH_NIGHTS) months += 1;
    byMonth.push(list.length >= MIN_MONTH_NIGHTS ? median(list.map((p) => p.minor)) : null);
  }
  const known = byMonth.filter((x): x is number => x !== null);
  const usual = median(known.length > 0 ? known : main.map((p) => p.minor))!;
  const monthBps = byMonth.map((x) => (x === null ? NEUTRAL_BPS : flatten(ratio(x, usual))));

  // each night against its own month, so a dear August does not make Saturdays look dear
  const against = main.map((p) => ({
    day: LocalDate.parse(p.date).dayOfWeek,
    bps: Math.round((p.minor * NEUTRAL_BPS) / (byMonth[month(p.date) - 1] ?? usual)),
  }));
  const weekdayBps = [1, 2, 3, 4, 5, 6, 7].map((day) => {
    const own = median(against.filter((a) => a.day === day).map((a) => a.bps));
    return own === null ? NEUTRAL_BPS : flatten(ratio(own, NEUTRAL_BPS));
  });

  const all = main.map((p) => p.minor);
  const lowest = all.reduce((a, b) => Math.min(a, b));
  const highest = all.reduce((a, b) => Math.max(a, b));
  const baseMinor = roundPrice(usual, input.currency, "unit");
  return {
    baseMinor,
    // 60 % of the base, or the lowest price that has been accepted before, whichever is higher
    // when it is still under the base: nobody wants a first run to go below every past price
    minMinor: Math.min(
      baseMinor,
      roundPrice(
        Math.max(Math.round(usual * 0.6), Math.min(lowest, usual)),
        input.currency,
        "unit",
      ),
    ),
    maxMinor: Math.max(
      baseMinor,
      roundPrice(Math.max(usual * 3, Math.round(highest * 1.25)), input.currency, "unit"),
    ),
    monthBps,
    weekdayBps,
    source: useSold ? "bookings" : "calendar",
    nights: main.length,
    months,
  };
}
