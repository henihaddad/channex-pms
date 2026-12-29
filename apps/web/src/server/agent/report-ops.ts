import { z } from "zod";
import {
  accountLanguage,
  columnKind,
  columnName,
  periodText,
  REPORT_FACTS,
  REPORT_KEYS,
  REPORT_PERIODS,
  REPORTS,
  reportWords,
  withoutEnding,
  type Cell,
  type CellKind,
  type ColumnKey,
  type ReportRow,
} from "@pms/core";
import { given } from "@/api/given";
import { chosenDays, reportHref } from "@/lib/report-address";
import { container } from "../container";
import { badRequest } from "../errors";
import { mayRead, readReport } from "../reports";
import { day, id, op } from "./op";

/**
 * The reports for the host's assistant and for other programs (spec 04 §4.7a, spec 11 §11.3): the
 * same tables as on the pages and in the files, through the same checks. Cells stay what they are,
 * and every column says its unit.
 */

/** What a program has to know to read a cell. */
const UNIT: Readonly<Record<CellKind, string>> = {
  text: "text",
  word: "text",
  channel: "text",
  country: "country_code",
  day: "day",
  month: "month",
  count: "number",
  decimal: "number",
  minutes: "minutes",
  money: "minor_units",
  share: "basis_points",
  change: "basis_points",
};

const listReports = op({
  name: "list_reports",
  title: "Which reports there are",
  description:
    "Every report this account may read: what it answers, its columns, and the period it usually covers. Run one with run_report.",
  permission: "report:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/reports" },
  run: async (ctx) => {
    const words = reportWords(accountLanguage(ctx.locale));
    return {
      reports: REPORT_KEYS.filter((key) => mayRead(ctx, key)).map((key) => ({
        report: key,
        name: words.reports[key].name,
        about: words.reports[key].about,
        group: REPORTS[key].group,
        usualPeriod: REPORTS[key].periods[0]!,
        columns: REPORTS[key].columns,
      })),
      periods: REPORT_PERIODS,
    };
  },
});

const asked = z.object({
  report: z.enum(REPORT_KEYS),
  period: z.enum(REPORT_PERIODS).optional().describe("A stretch by name, seen from today"),
  firstDay: day.optional().describe("With lastDay: the days it covers, both included"),
  lastDay: day.optional(),
  propertyId: id.optional().describe("Only this property"),
  sort: z
    .string()
    .regex(/^[a-z0-9_]+\.(asc|desc)$/, "a column and .asc or .desc")
    .optional()
    .describe("For example revenue.desc"),
  limit: given(z.number().int().min(1).max(1000)).default(100),
});

/** A page falls back to what it usually shows; a program has to hear that it asked for nothing. */
function refuseUnclear(i: z.output<typeof asked>): void {
  const days = Boolean(i.firstDay ?? i.lastDay);
  if (i.period && days) throw badRequest("Give either period, or firstDay and lastDay");
  if (days && !(i.firstDay && i.lastDay && chosenDays(i.firstDay, i.lastDay)))
    throw badRequest("firstDay and lastDay go together, at most five years apart");
  const column = i.sort?.split(".")[0];
  const columns: readonly string[] = ["currency", ...REPORTS[i.report].columns];
  if (column && !columns.includes(column))
    throw badRequest(`${i.report} can be sorted by ${columns.join(", ")}`);
}

const runReport = op({
  name: "run_report",
  title: "Read a report",
  description:
    "The numbers of the business as a table, for questions about how it is going and for the books. The usual ones: by_month (occupancy, rates and revenue of every month beside the year before), kpi_summary (the same per property), channel_performance (revenue and commission per channel), pace_pickup (what is booked for the coming months against last year), city_tax (what to declare to the town), transactions (every payment, refund, expense and owner payout, with who and what for), payments_by_method, daily_revenue, arrivals, guest_countries, review_scores. Give a period, or firstDay and lastDay (both included); without either it covers what the report usually does. columns say the unit of each: minor_units are integers in the row's currency (12000 = 120.00), basis_points are hundredths of a percent (8330 = 83.3%). Never add up rows of two currencies: totals has one line for each. countedAs says what is in the numbers and what is not; mention it when it matters for the answer. rowsInAll says when the list was cut at limit. link is the page to show the host.",
  permission: "report:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: asked,
  rest: { method: "GET", path: "/api/v1/reports/{id}/rows", idKey: "report" },
  run: async (ctx, i) => {
    refuseUnclear(i);
    const { key, table, language, address, place, namesHidden } = await readReport(ctx, i.report, {
      period: i.period,
      from: i.firstDay,
      to: i.lastDay,
      property: i.propertyId,
      sort: i.sort,
    });
    const value = (column: ColumnKey, cell: Cell): Cell =>
      columnKind(column) === "decimal" && typeof cell === "number"
        ? Math.round(cell * 10) / 10
        : cell;
    const line = (row: ReportRow) => ({
      ...Object.fromEntries(table.columns.map((c, at) => [c, value(c, row.cells[at] ?? null)])),
      ...(row.currency ? { currency: row.currency } : {}),
      ...(row.about ? { [`${row.about.kind}Id`]: row.about.id } : {}),
    });
    const words = reportWords(language);
    const base = withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");
    return {
      report: key,
      name: words.reports[key].name,
      countedAs: words.reports[key].counted,
      firstDay: address.period.start.toString(),
      lastDay: address.period.end.minusDays(1).toString(),
      days: periodText(address.period, language),
      property: place.property ? { id: place.property.id, title: place.property.title } : null,
      columns: table.columns
        .filter((c) => c !== "currency")
        .map((c) => ({ column: c, name: columnName(c, language), unit: UNIT[columnKind(c)] })),
      rows: table.rows.slice(0, i.limit).map((r) => line(r)),
      rowsInAll: table.rows.length,
      totals: table.totals.map((r) => line(r)),
      facts: table.facts.map((f) => ({
        name: words.facts[f.key],
        unit: UNIT[REPORT_FACTS[f.key]],
        value: f.value,
      })),
      /** This account may not read who the guests are. */
      namesHidden,
      link: `${base}${reportHref(key, address)}`,
    };
  },
});

export { listReports, runReport };

/** What this file adds to the list of tools (`ops.ts`). */
export const REPORT_OPS = [listReports, runReport] as const;
