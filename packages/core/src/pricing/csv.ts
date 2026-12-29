import { readCsv } from "../shared/csv.js";
import { LocalDate } from "../shared/local-date.js";
import { parseAmount } from "../shared/typed-amount.js";
import type { RateImportRow } from "./types.js";

/**
 * The CSV every pricing engine exports, and the one most properties actually arrive with
 * (spec 06 §6.7). Column names vary between PriceLabs, Wheelhouse and a spreadsheet somebody keeps
 * in their own language, so the header is matched by alias rather than by position.
 */
const ALIASES = {
  date: [
    "date",
    "night",
    "day",
    "stay_date",
    "check_in",
    "nuit",
    "jour",
    "fecha",
    "noche",
    "data",
    "noite",
    "notte",
    "datum",
    "nacht",
    "التاريخ",
    "تاريخ",
    "الليلة",
  ],
  listingRef: [
    "listing_id",
    "listing",
    "listing_ref",
    "rate_plan",
    "rate_plan_id",
    "room_type",
    "room_type_id",
    "unit",
    "id",
  ],
  price: [
    "price",
    "rate",
    "recommended_price",
    "final_price",
    "amount",
    "adr",
    "prix",
    "tarif",
    "precio",
    "tarifa",
    "preco",
    "prezzo",
    "preis",
    "prijs",
    "السعر",
    "سعر",
  ],
  minStay: [
    "min_stay",
    "minimum_stay",
    "min_nights",
    "minlos",
    "los",
    "sejour_min",
    "sejour_minimum",
    "nuits_min",
    "estancia_minima",
    "estadia_minima",
    "mindestaufenthalt",
    "أقل_إقامة",
  ],
} as const satisfies Record<string, readonly string[]>;
type Column = keyof typeof ALIASES;

/** A line nothing was read from: the validation report of §6.7. `text` is what stood there. */
export interface UnreadLine {
  line: number;
  problem: "date" | "order" | "price" | "min_stay" | "twice";
  text: string;
  /** The two days "04/10/2026" can mean, when nothing in the file says which. */
  couldBe?: [string, string];
}

export interface CsvParseResult {
  rows: RateImportRow[];
  /** Why nothing of the file can be read: there is nothing in it, or a column is missing. */
  problems: Array<"empty" | "no_date" | "no_price">;
  unread: UnreadLine[];
  /** Headers we recognised, so the UI can say what it read. */
  columns: Partial<Record<Column, string>>;
}

/** A header as it is compared: "Séjour min" and "sejour_min" are one name. */
const norm = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

const COLUMNS = Object.entries(ALIASES).map(
  ([field, aliases]) => [field as Column, new Set(aliases.map(norm))] as const,
);

function dateOf(year: string, month: string, day: string): string | null {
  try {
    return LocalDate.parse(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`).toString();
  } catch {
    return null;
  }
}

/** Two numbers and a year. With points the day always comes first; with "/" or "-" it depends. */
const NUMBERS = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})(?!\d)/;

/**
 * Whether "04/10/2026" is written day first: one date in the file that goes past twelve settles it
 * for all of them. Null when none does, or when two of them disagree.
 */
function dayFirst(dates: readonly string[]): boolean | null {
  const seen = new Set<boolean>();
  for (const raw of dates) {
    const [, a, mark, b] = NUMBERS.exec(raw) ?? [];
    if (mark === "." || !a || !b) continue;
    if (Number(a) > 12) seen.add(true);
    if (Number(b) > 12) seen.add(false);
  }
  return seen.size === 1 ? [...seen][0]! : null;
}

/** One night as a file writes it: a date, two dates it could be, or null when it is none. */
function nightOf(raw: string, first: boolean | null): string | [string, string] | null {
  const iso = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/.exec(raw);
  if (iso) return dateOf(iso[1]!, iso[3]!, iso[4]!);
  const [, a, mark, b, year] = NUMBERS.exec(raw) ?? [];
  if (!a || !b || !year) return null;
  if (mark === "." || a === b) return dateOf(year, b, a);
  if (first !== null) return first ? dateOf(year, b, a) : dateOf(year, a, b);
  const both = [dateOf(year, b, a), dateOf(year, a, b)] as const;
  return both[0] && both[1] ? [both[0], both[1]] : null;
}

/** The longest minimum stay a night can have (spec 06 §6.2). */
const MAX_MIN_STAY = 365;
/** "2" or a spreadsheet's "2.0"; undefined when the cell is empty, null when it is no number of nights. */
function nightsOf(raw: string): number | null | undefined {
  if (raw === "") return undefined;
  const n = Number(/^(\d{1,3})(?:[.,]0+)?$/.exec(raw)?.[1]);
  return n >= 1 && n <= MAX_MIN_STAY ? n : null;
}

/**
 * Read an export in the property's currency: "12000" is twelve thousand yen and "120.500" is 120 and
 * a half dinars. A price below zero is not a price.
 */
export function parseRateImportCsv(text: string, currency: string): CsvParseResult {
  const [header, ...lines] = readCsv(text);
  const result: CsvParseResult = { rows: [], problems: [], unread: [], columns: {} };
  if (!header) {
    result.problems.push("empty");
    return result;
  }
  const names = header.cells.map(norm);
  const index: Partial<Record<Column, number>> = {};
  for (const [field, aliases] of COLUMNS) {
    const at = names.findIndex((n) => aliases.has(n));
    if (at < 0) continue;
    index[field] = at;
    result.columns[field] = header.cells[at]!;
  }
  if (index.date === undefined) result.problems.push("no_date");
  if (index.price === undefined) result.problems.push("no_price");
  if (result.problems.length > 0) return result;

  const at = (cells: readonly string[], f: Column): string => {
    const col = index[f];
    return col === undefined ? "" : (cells[col] ?? "");
  };
  const first = dayFirst(lines.map((l) => at(l.cells, "date")));
  const seen = new Set<string>();
  for (const { line, cells } of lines) {
    const unread = (problem: UnreadLine["problem"], what: string): void => {
      result.unread.push({ line, problem, text: what });
    };
    const written = at(cells, "date");
    const date = nightOf(written, first);
    if (Array.isArray(date)) {
      result.unread.push({ line, problem: "order", text: written, couldBe: date });
      continue;
    }
    if (!date) {
      unread("date", written);
      continue;
    }
    const priceMinor = parseAmount(at(cells, "price"), currency);
    if (priceMinor === null) {
      unread("price", at(cells, "price"));
      continue;
    }
    const listingRef = at(cells, "listingRef");
    const minStay = nightsOf(at(cells, "minStay"));
    if (minStay === null) {
      unread("min_stay", at(cells, "minStay"));
      continue;
    }
    const key = `${listingRef}|${date}`;
    if (seen.has(key)) {
      unread("twice", listingRef ? `${date} (${listingRef})` : date);
      continue;
    }
    seen.add(key);
    result.rows.push({
      date,
      listingRef,
      priceMinor,
      ...(minStay === undefined ? {} : { minStay }),
    });
  }
  return result;
}
