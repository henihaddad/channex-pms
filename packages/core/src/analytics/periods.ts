import { DateRange } from "../shared/date-range.js";
import { LocalDate } from "../shared/local-date.js";

/**
 * The stretches of days people ask a report for (spec 11 §11.3). Weeks begin on Monday. "Last 30
 * days" ends with today and "next 30 days" begins with it, so both hold tonight; a calendar month,
 * quarter or year is always whole.
 */
export const REPORT_PERIODS = [
  "today",
  "tomorrow",
  "yesterday",
  "next_7",
  "next_30",
  "next_90",
  "last_week",
  "last_7",
  "last_30",
  "last_90",
  "this_month",
  "next_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
  "last_12_months",
] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

/** The first day of the month `by` months after the one `day` is in. */
function monthStart(day: LocalDate, by = 0): LocalDate {
  const months = day.year * 12 + day.month - 1 + by;
  return LocalDate.of(Math.floor(months / 12), (months % 12) + 1, 1);
}

const months = (from: LocalDate, count: number): DateRange =>
  DateRange.of(from, monthStart(from, count));
const days = (from: LocalDate, count: number): DateRange =>
  DateRange.of(from, from.plusDays(count));

const RANGE: Readonly<Record<ReportPeriod, (today: LocalDate) => DateRange>> = {
  today: (d) => days(d, 1),
  tomorrow: (d) => days(d.plusDays(1), 1),
  yesterday: (d) => days(d.minusDays(1), 1),
  next_7: (d) => days(d, 7),
  next_30: (d) => days(d, 30),
  next_90: (d) => days(d, 90),
  last_week: (d) => days(d.minusDays(d.dayOfWeek - 1 + 7), 7),
  last_7: (d) => days(d.minusDays(6), 7),
  last_30: (d) => days(d.minusDays(29), 30),
  last_90: (d) => days(d.minusDays(89), 90),
  this_month: (d) => months(monthStart(d), 1),
  next_month: (d) => months(monthStart(d, 1), 1),
  last_month: (d) => months(monthStart(d, -1), 1),
  this_quarter: (d) => months(monthStart(d, -((d.month - 1) % 3)), 3),
  last_quarter: (d) => months(monthStart(d, -((d.month - 1) % 3) - 3), 3),
  this_year: (d) => months(LocalDate.of(d.year, 1, 1), 12),
  last_year: (d) => months(LocalDate.of(d.year - 1, 1, 1), 12),
  last_12_months: (d) => months(monthStart(d, -11), 12),
};

export const periodRange = (period: ReportPeriod, today: LocalDate): DateRange =>
  RANGE[period](today);

export const isReportPeriod = (value: unknown): value is ReportPeriod =>
  (REPORT_PERIODS as readonly unknown[]).includes(value);

/** The same days a year earlier: whole months stay whole, and 29 February becomes the 28th. */
export function yearBefore(period: DateRange): DateRange {
  const { start, end } = period;
  // a month's end is its last day, whichever that was
  const then = end.day === 1 ? end.yearBefore() : end.minusDays(1).yearBefore().plusDays(1);
  return DateRange.of(start.yearBefore(), then);
}

/** How many nights of a period are in each month, by "2026-12". */
export function nightsByMonth({ start, end }: DateRange): Map<string, number> {
  const nights = new Map<string, number>();
  for (let from = start; from.isBefore(end);) {
    const next = monthStart(from, 1);
    const to = next.isBefore(end) ? next : end;
    nights.set(from.toString().slice(0, 7), from.daysUntil(to));
    from = to;
  }
  return nights;
}
