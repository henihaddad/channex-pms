import { Temporal } from "temporal-polyfill";

const MS_A_DAY = 86_400_000;

/** Whole days from 1 January 1970 to a day of the calendar. A day that does not exist throws. */
function dayNumberOf(year: number, month: number, day: number): number {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  // 30 February would silently become 2 March
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day)
    throw new RangeError(`No such day: ${String(year)}-${String(month)}-${String(day)}`);
  return at.getTime() / MS_A_DAY;
}

const twoDigits = (n: number): string => (n < 10 ? `0${String(n)}` : String(n));

/**
 * A calendar date with no time and no zone. A hotel night is a LocalDate,
 * never an instant (spec 14 §14.7).
 *
 * Kept as a whole number of days, so that adding, comparing and counting nights cost nothing:
 * a calendar page does it hundreds of thousands of times, and Temporal's polyfill takes thirty
 * microseconds to say how many nights lie between two days. Temporal is still what the tests
 * compare every answer with, and what knows which day it is in a time zone.
 */
export class LocalDate {
  private constructor(private readonly dayNumber: number) {}

  static of(year: number, month: number, day: number): LocalDate {
    return new LocalDate(dayNumberOf(year, month, day));
  }

  /** Parse an ISO 8601 date, "2026-08-21". Anything else throws. */
  static parse(iso: string): LocalDate {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new TypeError(`Not an ISO date: "${iso}"`);
    return LocalDate.of(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8)));
  }

  /** Today in the given IANA time zone. A property's "today" is its own zone, never the server's. */
  static today(timeZone: string): LocalDate {
    const { year, month, day } = Temporal.Now.plainDateISO(timeZone);
    return LocalDate.of(year, month, day);
  }

  /** The day as the platform's calendar has it; always read in UTC, where every day has 24 hours. */
  private get inUtc(): Date {
    return new Date(this.dayNumber * MS_A_DAY);
  }

  get year(): number {
    return this.inUtc.getUTCFullYear();
  }

  get month(): number {
    return this.inUtc.getUTCMonth() + 1;
  }

  get day(): number {
    return this.inUtc.getUTCDate();
  }

  /** ISO weekday, Monday = 1 … Sunday = 7. */
  get dayOfWeek(): number {
    return this.inUtc.getUTCDay() || 7;
  }

  plusDays(n: number): LocalDate {
    if (!Number.isInteger(n)) throw new RangeError(`Not a whole number of days: ${String(n)}`);
    return new LocalDate(this.dayNumber + n);
  }

  minusDays(n: number): LocalDate {
    return this.plusDays(-n);
  }

  /** The same day of a later month; a month without that day gives its last one (31 Aug + 6 = 28 Feb). */
  plusMonths(n: number): LocalDate {
    const months = this.year * 12 + this.month - 1 + n;
    const firstOf = (m: number) => LocalDate.of(Math.floor(m / 12), (((m % 12) + 12) % 12) + 1, 1);
    const first = firstOf(months);
    const length = first.daysUntil(firstOf(months + 1));
    return first.plusDays(Math.min(this.day, length) - 1);
  }

  /** Signed number of days from this date until `other`. */
  daysUntil(other: LocalDate): number {
    return other.dayNumber - this.dayNumber;
  }

  compare(other: LocalDate): -1 | 0 | 1 {
    return Math.sign(this.dayNumber - other.dayNumber) as -1 | 0 | 1;
  }

  equals(other: LocalDate): boolean {
    return this.dayNumber === other.dayNumber;
  }

  isBefore(other: LocalDate): boolean {
    return this.dayNumber < other.dayNumber;
  }

  isAfter(other: LocalDate): boolean {
    return this.dayNumber > other.dayNumber;
  }

  /** ISO string, "2026-08-21". Safe as a map key and a database value. */
  toString(): string {
    const at = this.inUtc;
    const [year, month, day] = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate()];
    return `${String(year).padStart(4, "0")}-${twoDigits(month)}-${twoDigits(day)}`;
  }

  toJSON(): string {
    return this.toString();
  }
}
