/**
 * Rows for a spreadsheet (RFC 4180). What a guest or a channel wrote is data: a cell that a
 * spreadsheet would run as a formula ("=HYPERLINK(…)", "@SUM", "+cmd|…") is written with an
 * apostrophe in front, which spreadsheets take as "this is text". A phone number or an amount
 * starts with a sign too and is left alone, because only digits and separators follow.
 */
export type CsvCell = string | number | boolean | null | undefined;

const RUNS = /^[=+\-@\t\r]/;
const ONLY_NUMBERS = /^[+-]?[\d\s().,/-]*$/;

function cell(value: CsvCell): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = RUNS.test(text) && !ONLY_NUMBERS.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** By this first character Excel knows the file is UTF-8; without it "José" and Arabic come out wrong. */
const UTF_8 = "\uFEFF";

export function csvText(rows: ReadonlyArray<readonly CsvCell[]>): string {
  return UTF_8 + rows.map((r) => `${r.map(cell).join(",")}\r\n`).join("");
}
