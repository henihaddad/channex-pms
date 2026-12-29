import type { AccountLanguage, LetterFact, LetterTable } from "../mail/types.js";
import type { DateRange } from "../shared/date-range.js";
import { reportWords } from "./report-words/index.js";
import { cellText, columnName, isFigure, periodText, totalCells } from "./report-text.js";
import {
  columnKind,
  REPORT_FACTS,
  REPORTS,
  type Cadence,
  type ColumnKey,
  type ReportRow,
  type ReportTable,
} from "./reports.js";

/** What fits in a mail that somebody reads standing up; the attached file has every row. */
const SHOWN = 20;

/** The columns that say most, where there is no room for all: in a mail and on paper. */
export const briefColumns = (table: ReportTable): ColumnKey[] =>
  table.columns.filter((c) => c === "currency" || REPORTS[table.key].brief.includes(c));

/** A row as somebody reads it, in these columns alone; empty where there is no value. */
export const rowTexts = (
  table: ReportTable,
  row: ReportRow,
  columns: readonly ColumnKey[],
  language: AccountLanguage,
): string[] =>
  columns.map((c) =>
    cellText(columnKind(c), row.cells[table.columns.indexOf(c)] ?? null, row.currency, language),
  );

/** A line of totals in these columns, with its word in the first empty one. */
export const totalTexts = (
  table: ReportTable,
  row: ReportRow,
  columns: readonly ColumnKey[],
  language: AccountLanguage,
): string[] =>
  totalCells(
    rowTexts(table, row, columns, language).map((text) => text || null),
    reportWords(language).total,
  ).map((text) => text ?? "");

/**
 * What the letter around a report says (spec 11 §11.3, `scheduled_report` in `mail/`): the columns
 * that say most and the first rows, so that who arrives today is read without opening anything.
 * Written in the language of whoever set it up; the letter's own sentences are in `mail/`.
 */
export function reportMail(
  table: ReportTable,
  language: AccountLanguage,
  about: {
    period: DateRange;
    property: string | null;
    cadence: Cadence;
    /** What somebody called this mailing: its subject, in place of the report's own name. */
    name?: string;
  },
): Record<string, string> {
  const say = reportWords(language);
  const { name } = say.reports[table.key];
  const period = periodText(about.period, language);
  const columns = briefColumns(table);
  const facts: LetterFact[] = table.facts
    .filter((f) => f.value !== null)
    .map((f) => ({
      label: say.facts[f.key],
      value: cellText(REPORT_FACTS[f.key], f.value, null, language),
    }));
  const list: LetterTable = {
    columns: columns.map((c) => ({
      label: columnName(c, language),
      figure: isFigure(columnKind(c)),
    })),
    rows: table.rows.slice(0, SHOWN).map((r) => rowTexts(table, r, columns, language)),
    totals: table.totals.map((r) => totalTexts(table, r, columns, language)),
  };
  return {
    subject: [about.name || name, period, ...(about.property ? [about.property] : [])].join(" · "),
    title: name,
    period,
    property: about.property ?? say.allProperties,
    cadence: about.cadence,
    facts: JSON.stringify(facts),
    ...(list.rows.length > 0 ? { table: JSON.stringify([list]) } : { nothing: say.nothing }),
    ...(table.rows.length > SHOWN
      ? {
          shown: cellText("count", SHOWN, null, language),
          rows: cellText("count", table.rows.length, null, language),
        }
      : {}),
  };
}
