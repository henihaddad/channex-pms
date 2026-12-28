import { escapeMarkup } from "./markup.js";
import { zip } from "./zip.js";

/**
 * An Excel file (Office Open XML), written without a library: real dates, amounts with the decimals
 * of their currency, percentages and totals, which open the same in Excel, LibreOffice, Numbers and
 * Google Sheets. How a number looks (1,234.50 or 1 234,50) is up to the program that opens it, so
 * a file made for one country reads right in another.
 */
export type WorkbookCell =
  | null
  | { text: string; bold?: boolean }
  /** ISO day. */
  | { date: string; format: "day" | "month"; bold?: boolean }
  /** The number as text, exactly as it is to be stored. */
  | {
      number: string;
      format: "whole" | "decimal" | "percent" | "amount";
      /** Of an amount: 0, 2 or 3 (ISO 4217). */
      decimals?: number;
      bold?: boolean;
    };

export interface WorkbookSheet {
  name: string;
  /** Column names: bold, always in view, with a filter. A sheet without them is a plain list. */
  header: readonly string[];
  rows: ReadonlyArray<readonly WorkbookCell[]>;
  /** Totals under the list, outside its filter. */
  footer: ReadonlyArray<readonly WorkbookCell[]>;
}

export interface Workbook {
  sheets: readonly WorkbookSheet[];
  /** Arabic: the first column stands on the right. */
  rightToLeft?: boolean;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

/** What XML 1.0 can hold; the rest cannot be written at all, not even escaped. */
function inXml(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  if (code < 0x20) return code === 0x09 || code === 0x0a || code === 0x0d;
  // half of a pair on its own is no character
  return code < 0xd800 || (code > 0xdfff && code !== 0xfffe && code !== 0xffff);
}

const writable = (text: string): string => Array.from(text).filter(inXml).join("");
const escape = (text: string): string => escapeMarkup(writable(text));

/** A cell holds 32,767 characters. */
const MOST = 32_767;

/** A, B, … Z, AA, AB … */
export function columnLetters(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCodePoint(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Days since 30 December 1899, which is how a spreadsheet keeps a date. */
export const serialDay = (iso: string): number =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);

/**
 * Number formats. 14 is "a short date" in the reader's own country; the others are written with the
 * separators of the program that opens the file.
 */
const FORMATS = {
  text: 0,
  day: 14,
  whole: 3,
  amount2: 4,
  month: 164,
  decimal: 165,
  percent: 166,
  amount3: 167,
} as const;
type FormatName = keyof typeof FORMATS;
const CUSTOM: ReadonlyArray<readonly [FormatName, string]> = [
  ["month", "mmmm yyyy"],
  ["decimal", "#,##0.0"],
  ["percent", "0.0%"],
  ["amount3", "#,##0.000"],
];
const ORDER = Object.keys(FORMATS) as FormatName[];
/** Every format plain, then every format bold; the last one is a column name. */
const styleOf = (format: FormatName, bold: boolean): number =>
  ORDER.indexOf(format) + (bold ? ORDER.length : 0);
const HEADER_STYLE = ORDER.length * 2;

function styles(): string {
  const xf = (format: FormatName, font: number) =>
    `<xf numFmtId="${String(FORMATS[format])}" fontId="${String(font)}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"${font ? ' applyFont="1"' : ""}/>`;
  const header =
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>';
  const cells = [...ORDER.map((f) => xf(f, 0)), ...ORDER.map((f) => xf(f, 1)), header];
  return (
    `${XML}<styleSheet xmlns="${MAIN}">` +
    `<numFmts count="${String(CUSTOM.length)}">${CUSTOM.map(([name, code]) => `<numFmt numFmtId="${String(FORMATS[name])}" formatCode="${escape(code)}"/>`).join("")}</numFmts>` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F3F1"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${String(cells.length)}">${cells.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>"
  );
}

const textCell = (at: string, text: string, style: number): string =>
  `<c r="${at}" s="${String(style)}" t="inlineStr"><is><t xml:space="preserve">${escape(text.slice(0, MOST))}</t></is></c>`;

function cellXml(cell: WorkbookCell, at: string): string {
  if (cell === null) return "";
  const bold = cell.bold ?? false;
  if ("text" in cell) return textCell(at, cell.text, styleOf("text", bold));
  if ("date" in cell)
    return `<c r="${at}" s="${String(styleOf(cell.format, bold))}"><v>${String(serialDay(cell.date))}</v></c>`;
  const format: FormatName =
    cell.format !== "amount"
      ? cell.format
      : cell.decimals === 0
        ? "whole"
        : cell.decimals === 3
          ? "amount3"
          : "amount2";
  return `<c r="${at}" s="${String(styleOf(format, bold))}"><v>${escape(cell.number)}</v></c>`;
}

/** About how many characters a cell needs, to give every column a width it can be read in. */
function widthOf(cell: WorkbookCell): number {
  if (cell === null) return 0;
  if ("text" in cell) return Math.max(...cell.text.split("\n").map((l) => l.length));
  if ("date" in cell) return cell.format === "month" ? 15 : 11;
  return cell.number.length + (cell.format === "amount" ? 3 : 1);
}

const NARROWEST = 9;
const WIDEST = 60;

function sheetXml(sheet: WorkbookSheet, first: boolean, rightToLeft: boolean): string {
  const head = sheet.header.length > 0;
  const lines = [...sheet.rows, ...sheet.footer];
  const columns = Math.max(sheet.header.length, ...lines.map((r) => r.length), 1);
  const widths = Array.from({ length: columns }, (_, c) => {
    // a long column name wraps, so it asks for half its length
    const name = Math.ceil((sheet.header[c]?.length ?? 0) / 2) + 4;
    const longest = lines.reduce((a, r) => Math.max(a, widthOf(r[c] ?? null)), name);
    return Math.min(Math.max(longest + 2, NARROWEST), WIDEST);
  });
  const row = (cells: readonly WorkbookCell[], n: number): string =>
    `<row r="${String(n)}">${cells.map((cell, c) => cellXml(cell, `${columnLetters(c)}${String(n)}`)).join("")}</row>`;
  const last = columnLetters(columns - 1);
  const offset = head ? 2 : 1;
  const names = head
    ? `<row r="1" ht="32" customHeight="1">${sheet.header.map((name, c) => textCell(`${columnLetters(c)}1`, name, HEADER_STYLE)).join("")}</row>`
    : "";
  const view =
    `<sheetView workbookViewId="0"${first ? ' tabSelected="1"' : ""}${rightToLeft ? ' rightToLeft="1"' : ""}>` +
    `${head ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ""}</sheetView>`;
  const filter =
    head && sheet.rows.length > 0
      ? `<autoFilter ref="A1:${last}${String(sheet.rows.length + 1)}"/>`
      : "";
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetViews>${view}</sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
    `<cols>${widths.map((w, c) => `<col min="${String(c + 1)}" max="${String(c + 1)}" width="${String(w)}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${names}${lines.map((cells, i) => row(cells, i + offset)).join("")}</sheetData>${filter}</worksheet>`
  );
}

/** At most 31 characters, none of []:*?/\, no apostrophe at an end, and no two alike. */
export function sheetNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const clean =
      writable(name.replace(/[[\]:*?/\\]/g, " "))
        .trim()
        .slice(0, 31)
        .replace(/^'|'$/g, "")
        .trim() || "Sheet";
    let unique = clean;
    for (let n = 2; taken.has(unique.toLowerCase()); n++) {
      const end = ` (${String(n)})`;
      unique = clean.slice(0, 31 - end.length) + end;
    }
    taken.add(unique.toLowerCase());
    return unique;
  });
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function xlsx(book: Workbook): Uint8Array {
  const names = sheetNames(book.sheets.map((s) => s.name));
  const count = book.sheets.length;
  const part = (n: number) => `worksheets/sheet${String(n + 1)}.xml`;
  const text = new TextEncoder();
  const files: Array<[string, string]> = [
    [
      "[Content_Types].xml",
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/${part(i)}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    ],
    [
      "_rels/.rels",
      `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><bookViews><workbookView/></bookViews><sheets>${names.map((name, i) => `<sheet name="${escape(name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`).join("")}</sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">${names.map((_, i) => `<Relationship Id="rId${String(i + 1)}" Type="${RELATIONS}/worksheet" Target="${part(i)}"/>`).join("")}<Relationship Id="rId${String(count + 1)}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ["xl/styles.xml", styles()],
    ...book.sheets.map((sheet, i): [string, string] => [
      `xl/${part(i)}`,
      sheetXml(sheet, i === 0, book.rightToLeft ?? false),
    ]),
  ];
  return zip(files.map(([name, xml]) => ({ name, data: text.encode(xml) })));
}
