import type { getTranslations } from "next-intl/server";
import type { ReportCell, ReportResult } from "@pms/jobs";
import {
  channelLabel,
  dayMonthYear,
  duration,
  exactMoney,
  figure,
  monthShort,
  tenths,
} from "@/lib/format";

type Words = Awaited<ReturnType<typeof getTranslations<"reports">>>;

/** A report as the page shows it: headings and values in the reader's words. */
export interface ShownReport {
  columns: Array<{ key: string; label: string; numeric: boolean }>;
  rows: string[][];
}

const heading = (key: string, t: Words): string => {
  if (/^\d/.test(key))
    return key === "0" ? t("sameDay") : t("daysAhead", { range: key.replace("-", "–") });
  for (const from of ["col", "metric"] as const)
    if (t.has(`${from}.${key}`)) return t(`${from}.${key}`);
  return key.replace(/_/g, " ");
};

const isFigure = (cell: ReportCell): boolean =>
  typeof cell === "number" ||
  (cell !== null && typeof cell === "object" && ("minor" in cell || "bps" in cell));

function written(cell: ReportCell, key: string, t: Words, locale: string): string {
  if (cell === null || cell === "") return "—";
  if (typeof cell === "number")
    return key === "median_minutes" ? duration(cell, locale) : figure(cell, locale);
  if (typeof cell === "string") return cell;
  if ("minor" in cell) return exactMoney(cell.minor, cell.currency, locale);
  if ("bps" in cell) return tenths(cell.bps, locale);
  if ("on" in cell)
    return cell.on.length === 7
      ? `${monthShort(`${cell.on}-01`, locale)} ${cell.on.slice(0, 4)}`
      : dayMonthYear(cell.on, locale);
  if ("channel" in cell) return channelLabel(cell.channel, t("direct"));
  return t.has(`word.${cell.word}`) ? t(`word.${cell.word}`) : cell.word.replace(/_/g, " ");
}

/**
 * Two columns only help a spreadsheet: whether a commission is an estimate is said beside the
 * amount, and what a reply time is about is its first column.
 */
export function shown(result: ReportResult, t: Words, locale: string): ShownReport {
  const at = (key: string) => result.columns.indexOf(key);
  const commission = at("commission");
  const basis = at("commission_basis");
  const scope = at("scope");
  const name = at("name");
  const kept = result.columns
    .map((key, j) => ({ key, j }))
    .filter(({ j }) => ![basis, scope].includes(j));
  return {
    columns: kept.map(({ key, j }) => ({
      key,
      label: heading(key, t),
      numeric:
        result.rows.some((r) => isFigure(r[j] ?? null)) &&
        result.rows.every((r) => r[j] === null || isFigure(r[j] ?? null)),
    })),
    rows: result.rows.map((row) =>
      kept.map(({ key, j }) => {
        const text = written(row[j] ?? null, key, t, locale);
        const about = basis >= 0 && j === commission ? row[basis] : null;
        if (about && typeof about === "object" && "word" in about && about.word === "estimated")
          return `${text} ${t("estimate")}`;
        return j === name && row[j] === null && scope >= 0
          ? written(row[scope] ?? null, "scope", t, locale)
          : text;
      }),
    ),
  };
}
