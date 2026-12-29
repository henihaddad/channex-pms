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

/** One row of a file, with the line it starts on, counted from 1 as an editor counts. */
export interface CsvRow {
  line: number;
  cells: string[];
}

type Separator = "," | ";" | "\t" | null;

/**
 * What a file puts between its cells: whatever its first row has most of. A spreadsheet that writes
 * "210,50" for a price separates with ";", and every comma in that file belongs to a number. A
 * first row with none of them is a file of one column.
 */
function separatorOf(text: string): Separator {
  const count = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "\n") break;
    else if (c === "," || c === ";" || c === "\t") count[c] += 1;
  }
  const most = Math.max(...Object.values(count));
  if (most === 0) return null;
  return count[";"] === most ? ";" : count["\t"] === most ? "\t" : ",";
}

/**
 * A file from a spreadsheet (RFC 4180), whichever separator it uses: quoted cells may hold
 * separators and line breaks, cells are trimmed, and empty rows are left out. "sep=;" on top is a
 * note Excel leaves for itself.
 */
export function readCsv(text: string): CsvRow[] {
  const file = text.replace(/^\uFEFF/, "");
  const note = /^sep=([,;\t])\r?(?:\n|$)/i.exec(file);
  const body = note ? file.slice(note[0].length) : file;
  const separator = note ? (note[1] as Separator) : separatorOf(body.trimStart());

  const rows: CsvRow[] = [];
  let line = note ? 2 : 1;
  let row: CsvRow = { line, cells: [] };
  let cell = "";
  let quoted = false;
  const endCell = (): void => {
    row.cells.push(cell.trim());
    cell = "";
  };
  const endRow = (): void => {
    endCell();
    if (row.cells.some((c) => c !== "")) rows.push(row);
    row = { line, cells: [] };
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\n") line += 1;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (body[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (c === separator) endCell();
    else if (c === "\n") endRow();
    else cell += c;
  }
  endRow();
  return rows;
}
