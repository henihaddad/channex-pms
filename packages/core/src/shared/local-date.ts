import { Temporal } from "temporal-polyfill";

/**
 * A calendar date with no time and no zone. A hotel night is a LocalDate,
 * never an instant (spec 14 §14.7). Backed by Temporal.PlainDate.
 */
export class LocalDate {
  private constructor(private readonly plain: Temporal.PlainDate) {}

  static of(year: number, month: number, day: number): LocalDate {
    return new LocalDate(Temporal.PlainDate.from({ year, month, day }, { overflow: "reject" }));
  }

  /** Parse an ISO 8601 date, "2026-08-21". Anything else throws. */
  static parse(iso: string): LocalDate {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new TypeError(`Not an ISO date: "${iso}"`);
    return new LocalDate(Temporal.PlainDate.from(iso, { overflow: "reject" }));
  }

  /** Today in the given IANA time zone. A property's "today" is its own zone, never the server's. */
  static today(timeZone: string): LocalDate {
    return new LocalDate(Temporal.Now.plainDateISO(timeZone));
  }

  get year(): number {
    return this.plain.year;
  }

  get month(): number {
    return this.plain.month;
  }

  get day(): number {
    return this.plain.day;
  }

  /** ISO weekday, Monday = 1 … Sunday = 7. */
  get dayOfWeek(): number {
    return this.plain.dayOfWeek;
  }

  plusDays(n: number): LocalDate {
    return new LocalDate(this.plain.add({ days: n }));
  }

  minusDays(n: number): LocalDate {
    return this.plusDays(-n);
  }

  /** Signed number of days from this date until `other`. */
  daysUntil(other: LocalDate): number {
    // the polyfill writes out every duration it makes, which takes twenty times as long
    return dayNumber(other.toString()) - dayNumber(this.toString());
  }

  compare(other: LocalDate): -1 | 0 | 1 {
    return Temporal.PlainDate.compare(this.plain, other.plain) as -1 | 0 | 1;
  }

  equals(other: LocalDate): boolean {
    return this.compare(other) === 0;
  }

  isBefore(other: LocalDate): boolean {
    return this.compare(other) < 0;
  }

  isAfter(other: LocalDate): boolean {
    return this.compare(other) > 0;
  }

  /** ISO string, "2026-08-21". Safe as a map key and a database value. */
  toString(): string {
    return this.plain.toString();
  }

  toJSON(): string {
    return this.toString();
  }
}

/**
 * Whole days since 1 January 1970 for an ISO date. Loops over thousands of nights compare and
 * index by this integer; anything else uses `LocalDate`. No time zone is involved: the text is
 * a calendar date and UTC is only the ruler it is measured with.
 */
export function dayNumber(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
}

/**
 * French writes the first day of a month "1er janvier"; the formats of its locale say "1 janvier".
 * Takes a day or a stretch of days as `Intl` wrote it, and leaves every other language alone.
 */
export const firstOfMonth = (text: string, locale: string): string =>
  /^fr\b/i.test(locale)
    ? text.replace(
        /(^|[^\d\p{L}])1(?=[\s\u00a0\u202f]*[–-]|[\s\u00a0\u202f]\p{L})/gu,
        (_, before: string) => `${before}1er`,
      )
    : text;

/** One format for each time zone: making one takes forty times as long as using it. */
function perZone(
  locale: string,
  how: Intl.DateTimeFormatOptions,
): (iso: string, timeZone: string) => string {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (iso, timeZone) => {
    const format = made.get(timeZone) ?? new Intl.DateTimeFormat(locale, { ...how, timeZone });
    made.set(timeZone, format);
    return format.format(new Date(iso));
  };
}

/** The hour a clock on the wall of a place shows at an instant, "18:40". */
export const clockIn = perZone("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Where a day begins first: no listing's calendar is further ahead than this clock. */
export const DAY_BEGINS_AT = "Pacific/Kiritimati";

/** The calendar day it is at a place when an instant happens there. */
export const dayIn = perZone("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
