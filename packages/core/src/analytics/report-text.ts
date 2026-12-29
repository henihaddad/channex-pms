import { channelTitle } from "../channels/names.js";
import type { AccountLanguage } from "../mail/types.js";
import { amountText, withSign, writtenLocale } from "../shared/amount-text.js";
import { DateRange } from "../shared/date-range.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import type { CsvCell } from "../shared/csv.js";
import type { Workbook, WorkbookCell } from "../shared/xlsx.js";
import { plainDate, plainRange } from "../shared/typography.js";
import { reportWords } from "./report-words/index.js";
import {
  columnKind,
  hasMoney,
  REPORT_FACTS,
  isReportWord,
  type Cell,
  type CellKind,
  type ColumnKey,
  type ReportRow,
  type ReportTable,
} from "./reports.js";

const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const dates = (locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat(writtenLocale(locale), { timeZone: "UTC", ...options });
const DAY = { day: "numeric", month: "long", year: "numeric" } as const;

/** "Sat 14 Nov 2026": a day with its weekday, without the comma that English puts after it. */
const weekday = (iso: string, locale: string, month: "short" | "long"): string =>
  plainDate(dates(locale, { weekday: "short", ...DAY, month }), utc(iso)).replace(",", "");

const capital = (text: string, locale: string): string =>
  text.charAt(0).toLocaleUpperCase(writtenLocale(locale)) + text.slice(1);

/** "3 min", "1 hr 20 min", "2 days": a wait, as somebody says it. */
function waitText(minutes: number, language: AccountLanguage): string {
  const unit = (n: number, of: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(writtenLocale(language), {
      style: "unit",
      unit: of,
      unitDisplay: of === "day" ? "long" : "short",
      maximumFractionDigits: 0,
    }).format(n);
  const whole = Math.round(minutes);
  if (whole < 60) return unit(whole, "minute");
  const hours = Math.floor(whole / 60);
  if (hours >= 48) return unit(Math.round(hours / 24), "day");
  return whole % 60 ? `${unit(hours, "hour")} ${unit(whole % 60, "minute")}` : unit(hours, "hour");
}

/** The name of a country in the reader's language; a code nobody assigned stays a code. */
function countryName(code: string, language: AccountLanguage): string {
  if (!/^[A-Za-z]{2}$/.test(code)) return code;
  const names = new Intl.DisplayNames([writtenLocale(language)], { type: "region" });
  return names.of(code.toUpperCase()) ?? code;
}

/** A figure in the reader's language, with its sign in front where it has one or asks for one. */
const figureText = (
  value: number,
  language: AccountLanguage,
  options: Intl.NumberFormatOptions,
  signed = false,
): string => {
  const size = new Intl.NumberFormat(writtenLocale(language), options).format(Math.abs(value));
  if (value < 0) return withSign("−", size, language);
  return signed && value > 0 ? withSign("+", size, language) : size;
};
/** Basis points to a tenth of a percent, whatever they are, so that a column lines up. */
const percentText = (bps: number, language: AccountLanguage, signed: boolean): string =>
  figureText(
    Math.round(bps / 10) / 1000,
    language,
    { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 },
    signed,
  );

type Written = (cell: string, currency: string | null, language: AccountLanguage) => string;
const number =
  (maximumFractionDigits: number): Written =>
  (cell, _currency, language) =>
    figureText(Number(cell), language, { maximumFractionDigits });

/** How a cell of each kind is read. */
const WRITTEN: Readonly<Record<CellKind, Written>> = {
  text: (cell) => cell,
  day: (cell, _currency, language) => weekday(cell, language, "short"),
  month: (cell, _currency, language) =>
    capital(
      dates(language, { month: "long", year: "numeric" }).format(utc(`${cell}-01`)),
      language,
    ),
  count: number(0),
  decimal: number(1),
  minutes: (cell, _currency, language) => waitText(Number(cell), language),
  money: (cell, currency, language) =>
    currency ? amountText(Number(cell), currency, language) : cell,
  share: (cell, _currency, language) => percentText(Number(cell), language, false),
  change: (cell, _currency, language) => percentText(Number(cell), language, true),
  channel: (cell, _currency, language) => channelTitle(cell) ?? reportWords(language).direct,
  country: (cell, _currency, language) => countryName(cell, language),
  word: (cell, _currency, language) => {
    const { words } = reportWords(language);
    return isReportWord(cell) ? words[cell] : cell.replaceAll("_", " ");
  },
};

/** One cell in the reader's language; nothing where there is no value. */
export function cellText(
  kind: CellKind,
  cell: Cell,
  currency: string | null,
  language: AccountLanguage,
): string {
  if (cell === null || cell === "") return kind === "country" ? reportWords(language).unknown : "";
  return WRITTEN[kind](String(cell), currency, language);
}

/** Numbers stand under each other at the end of the column; words at its start. */
export const isFigure = (kind: CellKind): boolean =>
  ["count", "decimal", "minutes", "money", "share", "change"].includes(kind);

/** "December 2026", "2026", "Fri 14 Nov 2026", "3 – 16 November 2026": the days of a report. */
export function periodText(period: DateRange, language: AccountLanguage): string {
  const first = period.start;
  const last = period.end.minusDays(1);
  const start = utc(first.toString());
  if (first.equals(last)) return capital(weekday(first.toString(), language, "long"), language);
  const wholeMonths = first.day === 1 && period.end.day === 1;
  if (wholeMonths && first.month === 1 && period.end.month === 1 && last.year === first.year)
    return dates(language, { year: "numeric" }).format(start);
  const end = utc(last.toString());
  const months = dates(language, { month: "long", year: "numeric" });
  if (wholeMonths)
    return capital(
      last.year === first.year && last.month === first.month
        ? months.format(start)
        : plainRange(months, start, end),
      language,
    );
  return plainRange(dates(language, DAY), start, end);
}

/** What a column is called, with the unit where the number alone does not say it. */
export const columnName = (column: ColumnKey, language: AccountLanguage): string =>
  reportWords(language).columns[column];

/**
 * The rows in another order. Amounts of two currencies are never compared: rows are grouped by
 * currency first, the currency of the first row on top. What has no value stands last either way.
 */
export function sortRows(
  table: ReportTable,
  by: { column: ColumnKey; down: boolean },
  language: AccountLanguage,
): ReportRow[] {
  const at = table.columns.indexOf(by.column);
  if (at < 0) return table.rows;
  const kind = columnKind(by.column);
  const names = new Intl.Collator(writtenLocale(language), { numeric: true, sensitivity: "base" });
  const currencies = [...new Set(table.rows.map((r) => r.currency))];
  // days and months are ISO, so their own order is the calendar's
  const read = kind === "text" || kind === "day" || kind === "month";
  const text = (r: ReportRow): string =>
    read ? String(r.cells[at]) : cellText(kind, r.cells[at] ?? null, r.currency, language);
  const compare = isFigure(kind)
    ? (a: ReportRow, b: ReportRow) => Number(a.cells[at]) - Number(b.cells[at])
    : (a: ReportRow, b: ReportRow) => names.compare(text(a), text(b));
  return [...table.rows].sort((a, b) => {
    if (kind === "money" && a.currency !== b.currency)
      return currencies.indexOf(a.currency) - currencies.indexOf(b.currency);
    const missing = Number((a.cells[at] ?? null) === null) - Number((b.cells[at] ?? null) === null);
    if (missing !== 0) return missing;
    if ((a.cells[at] ?? null) === null) return 0;
    return by.down ? compare(b, a) : compare(a, b);
  });
}

/** A cell for another program to read: a dot for the decimals, no separators, ISO dates. */
function cellData(
  kind: CellKind,
  cell: Cell,
  currency: string | null,
  language: AccountLanguage,
): CsvCell {
  if (cell === null) return "";
  if (kind === "money" && currency) return Money.of(Number(cell), currency).toDecimalString();
  if (kind === "share" || kind === "change") return `${(Number(cell) / 100).toFixed(1)}%`;
  if (kind === "minutes") return Math.round(Number(cell));
  if (isFigure(kind)) return Number(cell);
  if (kind === "text" || kind === "day" || kind === "month") return cell;
  return cellText(kind, cell, currency, language);
}

/** With amounts in it a file says in which currency they are, even when there is only one. */
const fileColumns = (table: ReportTable): ColumnKey[] =>
  hasMoney(table.columns) && !table.columns.includes("currency")
    ? [...table.columns, "currency"]
    : table.columns;
const fileCell = (table: ReportTable, row: ReportRow, column: ColumnKey): Cell =>
  column === "currency" ? row.currency : (row.cells[table.columns.indexOf(column)] ?? null);

/**
 * The list alone, one line of names on top: for a spreadsheet or another program. Totals and the
 * sentence on how it is counted would be read as data here; they are in the Excel file.
 */
export function reportCsv(table: ReportTable, language: AccountLanguage): CsvCell[][] {
  const columns = fileColumns(table);
  return [
    columns.map((c) => columnName(c, language)),
    ...table.rows.map((row) =>
      columns.map((c) => cellData(columnKind(c), fileCell(table, row, c), row.currency, language)),
    ),
  ];
}

/** A line of totals with its word in the first empty cell: before it stands a currency, if anything. */
export function totalCells<T>(cells: ReadonlyArray<T | null>, word: T): Array<T | null> {
  const at = cells.indexOf(null);
  return cells.map((c, i) => (i === at ? word : c));
}

const BOLD = { bold: true } as const;

function sheetCell(
  kind: CellKind,
  cell: Cell,
  currency: string | null,
  language: AccountLanguage,
): WorkbookCell {
  if (cell === null || cell === "") return null;
  switch (kind) {
    case "money":
      return currency
        ? {
            number: Money.of(Number(cell), currency).toDecimalString(),
            format: "amount",
            decimals: Money.exponent(currency),
          }
        : null;
    case "share":
    case "change":
      return { number: String(Number(cell) / 10_000), format: "percent" };
    case "count":
      return { number: String(Number(cell)), format: "whole" };
    case "minutes":
      return { number: String(Math.round(Number(cell))), format: "whole" };
    case "decimal":
      return { number: String(Number(cell)), format: "decimal" };
    case "day":
      return { date: String(cell), format: "day" };
    case "month":
      return { date: `${String(cell)}-01`, format: "month" };
    default:
      return { text: cellText(kind, cell, currency, language) };
  }
}

/** The report as an Excel file: the table, its totals, and a sheet that says what it is. */
export function reportWorkbook(
  table: ReportTable,
  language: AccountLanguage,
  about: { period: DateRange; property: string | null; only?: string; madeOn: string },
): Workbook {
  const say = reportWords(language);
  const text = say.reports[table.key];
  const columns = fileColumns(table);
  const line = (row: ReportRow, bold: boolean): WorkbookCell[] =>
    columns.map((c) => {
      const cell = sheetCell(columnKind(c), fileCell(table, row, c), row.currency, language);
      return cell && bold ? { ...cell, ...BOLD } : cell;
    });
  const totals = table.totals.map((row) =>
    totalCells<NonNullable<WorkbookCell>>(line(row, true), { text: say.total, ...BOLD }),
  );
  const fact = (label: string, value: string): WorkbookCell[] => [
    { text: label, ...BOLD },
    { text: value },
  ];
  return {
    rightToLeft: language === "ar",
    sheets: [
      {
        name: text.name,
        header: columns.map((c) => columnName(c, language)),
        rows: table.rows.map((row) => line(row, false)),
        footer: totals,
      },
      {
        name: say.sheet.name,
        header: [],
        rows: [
          fact(say.sheet.report, text.name),
          fact(say.sheet.period, periodText(about.period, language)),
          fact(say.sheet.property, about.property ?? say.allProperties),
          ...(about.only ? [fact(say.sheet.only, about.only)] : []),
          fact(say.sheet.made, cellText("day", about.madeOn, null, language)),
          ...table.facts.map((f) =>
            fact(say.facts[f.key], cellText(REPORT_FACTS[f.key], f.value, null, language)),
          ),
          fact(say.sheet.counted, text.counted),
        ],
        footer: [],
      },
    ],
  };
}

/** From an address or a request: both days are in the period. */
export const daysBetween = (first: string, last: string): DateRange =>
  DateRange.of(LocalDate.parse(first), LocalDate.parse(last).plusDays(1));
