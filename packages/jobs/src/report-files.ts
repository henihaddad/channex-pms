import {
  cellText,
  columnKind,
  columnName,
  csvText,
  isFigure,
  periodText,
  reportCsv,
  REPORTS,
  reportWords,
  reportWorkbook,
  totalCells,
  xlsx,
  XLSX_TYPE,
  type DateRange,
  type MailFile,
  type ReportKey,
  type ReportLanguage,
  type ReportTable,
} from "@pms/core";
import { textPdf } from "./statement-pdf.js";

export const REPORT_FORMATS = ["xlsx", "csv", "pdf"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const isReportFormat = (value: unknown): value is ReportFormat =>
  (REPORT_FORMATS as readonly unknown[]).includes(value);

/** What a file has to say besides its rows. */
export interface ReportFileFacts {
  period: DateRange;
  /** The one listing it is about; null for all of them. */
  property: string | null;
  /** ISO day. */
  madeOn: string;
}

/** "city-tax-2026-11", "arrivals-2026-12-28", "daily-revenue-2026-12-03-to-2026-12-16". */
export function reportFileName(key: ReportKey, period: DateRange): string {
  const first = period.start;
  const last = period.end.minusDays(1);
  const months = first.day === 1 && period.end.day === 1;
  const days = first.equals(last)
    ? first.toString()
    : months && first.month === last.month && first.year === last.year
      ? first.toString().slice(0, 7)
      : months && first.month === 1 && last.month === 12 && first.year === last.year
        ? String(first.year)
        : `${first.toString()}-to-${last.toString()}`;
  return `${key.replaceAll("_", "-")}-${days}`;
}

const PDF_CHARACTERS = 94;

/** The columns that say most, on paper: numbers under each other, long names cut to the page. */
function reportPdf(
  table: ReportTable,
  language: ReportLanguage,
  about: ReportFileFacts,
): Uint8Array {
  const say = reportWords(language);
  const { name, counted } = say.reports[table.key];
  const columns = table.columns.filter(
    (c) => c === "currency" || REPORTS[table.key].brief.includes(c),
  );
  const read = (row: ReportTable["rows"][number]) =>
    columns.map(
      (c) =>
        cellText(
          columnKind(c),
          row.cells[table.columns.indexOf(c)] ?? null,
          row.currency,
          language,
        ) || null,
    );
  const lines: Array<Array<string | null>> = [
    columns.map((c) => columnName(c, language)),
    ...table.rows.map(read),
    ...table.totals.map((t) => totalCells(read(t), say.total)),
  ];
  const widths = columns.map((_, i) => Math.max(...lines.map((l) => l[i]?.length ?? 0)));
  const all = () => widths.reduce((a, w) => a + w + 2, 0);
  while (all() > PDF_CHARACTERS) widths[widths.indexOf(Math.max(...widths))]! -= 1;
  const fit = (text: string | null, i: number): string => {
    const width = widths[i]!;
    const cut = (text ?? "").length > width ? `${(text ?? "").slice(0, width - 1)}…` : (text ?? "");
    return isFigure(columnKind(columns[i]!)) ? cut.padStart(width) : cut.padEnd(width);
  };
  const [head, ...rest] = lines.map((l) => `  ${l.map((text, i) => fit(text, i)).join("  ")}`);
  return textPdf(
    [
      `${periodText(about.period, language)} · ${about.property ?? say.allProperties}`,
      `${say.sheet.made} ${cellText("day", about.madeOn, null, language)}`,
      "",
      ...(table.rows.length > 0 ? [head!, "", ...rest] : [say.mail.nothing]),
      "",
      ...wrapped(counted, 88),
    ],
    { title: name },
  );
}

function wrapped(text: string, width: number): string[] {
  const lines = [""];
  for (const word of text.split(" "))
    if (`${lines.at(-1)!} ${word}`.length > width) lines.push(word);
    else lines[lines.length - 1] = `${lines.at(-1)!} ${word}`.trim();
  return lines;
}

/** A report as a file, for a download or a mail (spec 11 §11.3). */
export function reportFile(
  table: ReportTable,
  format: ReportFormat,
  language: ReportLanguage,
  about: ReportFileFacts,
): MailFile {
  const name = reportFileName(table.key, about.period);
  switch (format) {
    case "xlsx":
      return {
        name: `${name}.xlsx`,
        type: XLSX_TYPE,
        content: xlsx(reportWorkbook(table, language, about)),
      };
    case "csv":
      return {
        name: `${name}.csv`,
        type: "text/csv; charset=utf-8",
        content: csvText(reportCsv(table, language)),
      };
    case "pdf":
      return {
        name: `${name}.pdf`,
        type: "application/pdf",
        // the writer has the letters of western Europe only
        content: reportPdf(table, language === "ar" ? "en" : language, about),
      };
  }
}
