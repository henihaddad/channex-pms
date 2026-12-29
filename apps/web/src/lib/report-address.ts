import {
  columnKind,
  DateRange,
  isFigure,
  isReportPeriod,
  LocalDate,
  periodRange,
  REPORTS,
  type ColumnKey,
  type ReportKey,
  type ReportPeriod,
} from "@pms/core";

/** The words after the question mark, as Next hands them over. */
export type Said = Readonly<Record<string, string | undefined>>;

/** Five years: longer than anybody compares days, and the most one page or file is asked to hold. */
export const MOST_DAYS = 1830;

export interface ReportSort {
  column: ColumnKey;
  down: boolean;
}

/** What the address of a report says, on the page as in its files. */
export interface ReportAddress {
  /** The stretch somebody picked by name; null for two days they chose. */
  preset: ReportPeriod | null;
  period: DateRange;
  propertyId: string | null;
  sort: ReportSort | null;
  /** Every row, not only the first ones. */
  all: boolean;
  /** Every column on a phone too, where only the main ones are shown. */
  wide: boolean;
}

function dayOf(text: string | undefined): LocalDate | null {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  try {
    return LocalDate.parse(text);
  } catch {
    return null;
  }
}

/** Two days somebody typed, both in the period, whichever comes first; null when they are none. */
export function chosenDays(from: string | undefined, to: string | undefined): DateRange | null {
  const [a, b] = [dayOf(from), dayOf(to ?? from)];
  if (!a || !b) return null;
  const [first, last] = a.isAfter(b) ? [b, a] : [a, b];
  return first.daysUntil(last) < MOST_DAYS ? DateRange.of(first, last.plusDays(1)) : null;
}

function sortOf(key: ReportKey, text: string | undefined): ReportSort | null {
  const [name, way] = (text ?? "").split(".");
  const columns: readonly string[] = ["currency", ...REPORTS[key].columns];
  return name && columns.includes(name)
    ? { column: name as ColumnKey, down: way === "desc" }
    : null;
}

/** The stretch an address names, two days somebody chose, or the usual one. */
export function periodOf(
  said: Said,
  usual: ReportPeriod,
  today: LocalDate,
): { preset: ReportPeriod | null; period: DateRange } {
  const chosen = isReportPeriod(said.period) ? null : chosenDays(said.from, said.to);
  if (chosen) return { preset: null, period: chosen };
  const preset = isReportPeriod(said.period) ? said.period : usual;
  return { preset, period: periodRange(preset, today) };
}

/**
 * The listing an address names. An id that was cut off stays as it is, for the server to say there
 * is no such listing: the figures of all of them would be taken for those of one.
 */
export const propertyOf = (said: Said): string | null => said.property || null;

export const reportAddress = (key: ReportKey, said: Said, today: LocalDate): ReportAddress => ({
  ...periodOf(said, REPORTS[key].periods[0]!, today),
  propertyId: propertyOf(said),
  sort: sortOf(key, said.sort),
  all: said.all === "1",
  wide: said.wide === "1",
});

/** The first and the last day of a period, both in it, as an address writes them. */
export const daysOf = (period: DateRange): { from: string; to: string } => ({
  from: period.start.toString(),
  to: period.end.minusDays(1).toString(),
});
const sortText = (s: ReportSort): string => `${s.column}.${s.down ? "desc" : "asc"}`;

/** The name of a stretch, unless it is the usual one, or the two days somebody chose. */
const daysSaid = (
  a: { preset?: ReportPeriod | null; period?: DateRange },
  usual: ReportPeriod,
): Record<string, string> =>
  a.preset === null && a.period
    ? daysOf(a.period)
    : a.preset && a.preset !== usual
      ? { period: a.preset }
      : {};

/** A path with the words that say something behind it. */
export function address(
  path: string,
  words: Record<string, string | false | null | undefined>,
): string {
  const query = new URLSearchParams(
    Object.entries(words).filter((w): w is [string, string] => Boolean(w[1])),
  ).toString();
  return query ? `${path}?${query}` : path;
}

/** The address of a report, with what is not worth saying left out. */
export const reportHref = (key: ReportKey, a: Partial<ReportAddress>): string =>
  address(`/reports/${key}`, {
    ...daysSaid(a, REPORTS[key].periods[0]!),
    property: a.propertyId,
    sort: a.sort && sortText(a.sort),
    all: a.all && "1",
    wide: a.wide && "1",
  });

/**
 * The stretches the front page of Reports offers. It opens with days that are over: a month that
 * has just begun would look like a bad one next to the month before it.
 */
export const OVERVIEW_PERIODS = [
  "last_30",
  "last_7",
  "last_90",
  "this_month",
  "last_month",
  "this_quarter",
  "this_year",
  "last_12_months",
  "next_30",
  "next_90",
] as const satisfies readonly ReportPeriod[];

/** What the address of that front page says. */
export interface OverviewAddress {
  preset: ReportPeriod | null;
  period: DateRange;
  propertyId: string | null;
  /** Of several currencies the one to read; that of most listings while it says nothing. */
  currency: string | null;
}

export const overviewAddress = (said: Said, today: LocalDate): OverviewAddress => ({
  ...periodOf(said, OVERVIEW_PERIODS[0], today),
  propertyId: propertyOf(said),
  currency: /^[A-Z]{3}$/.test(said.currency ?? "") ? said.currency! : null,
});

export const overviewHref = (a: Partial<OverviewAddress>): string =>
  address("/reports", {
    ...daysSaid(a, OVERVIEW_PERIODS[0]),
    property: a.propertyId,
    currency: a.currency,
  });

/** Where a report is as a file: with its days written out, because "last month" moves. */
export function reportFileHref(
  key: ReportKey,
  format: "xlsx" | "csv" | "pdf",
  a: Pick<ReportAddress, "period" | "propertyId" | "sort">,
): string {
  return address(`/api/v1/reports/${key}.${format}`, {
    ...daysOf(a.period),
    property: a.propertyId,
    sort: a.sort && sortText(a.sort),
  });
}

/** The order a press on a column's name asks for: large numbers first, words from A, then back. */
export const nextSort = (column: ColumnKey, now: ReportSort | null): ReportSort => ({
  column,
  down: now?.column === column ? !now.down : isFigure(columnKind(column)),
});
