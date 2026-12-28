import {
  cellText,
  columnKind,
  columnName,
  isFigure,
  LocalDate,
  periodRange,
  REPORTS,
  reportWords,
  totalCells,
  type ColumnKey,
  type ReportLanguage,
  type ReportRow,
  type ReportTable,
} from "@pms/core";
import Link from "@/components/link";
import { cn } from "@/components/ui";
import { nextSort, reportHref, type ReportSort } from "@/lib/report-address";

/** How the rows can be put in another order: by a press on the name of a column. */
export interface TableOrder {
  now: ReportSort | null;
  to: (sort: ReportSort) => string;
}

/** The first column that says more than a currency. */
const firstOf = (columns: readonly ColumnKey[]): ColumnKey =>
  columns.find((c) => c !== "currency") ?? columns[0]!;

/**
 * The column that names a row, and stands on top of it on a phone: the first one, and the guest
 * where that is only the day they come or go.
 */
const titleOf = (columns: readonly ColumnKey[]): ColumnKey =>
  columnKind(firstOf(columns)) === "day" && columns.includes("guest") ? "guest" : firstOf(columns);

/**
 * The table without the columns that hold nothing, and which those were: a budget nobody made and a
 * year nobody was here for take the room of what there is to read. The files keep every column.
 */
export function filled(table: ReportTable): { table: ReportTable; empty: ColumnKey[] } {
  const says = (at: number): boolean => table.rows.some(({ cells }) => (cells[at] ?? "") !== "");
  const kept = table.columns.map((c, at) => c === firstOf(table.columns) || says(at));
  const only = <T,>(list: readonly T[]): T[] => list.filter((_, at) => kept[at]);
  const row = (r: ReportRow): ReportRow => ({ ...r, cells: only(r.cells) });
  return {
    table: {
      ...table,
      columns: only(table.columns),
      rows: table.rows.map(row),
      totals: table.totals.map(row),
    },
    empty: table.columns.filter((_, at) => !kept[at]),
  };
}

/** Where a row leads, and the column to press. */
function wayTo(
  row: ReportRow,
  { columns }: ReportTable,
): { column: ColumnKey; href: string } | null {
  const { about } = row;
  if (!about) return null;
  const reference = columns.includes("guest") ? "guest" : "reference";
  switch (about.kind) {
    case "reservation":
      return { column: reference, href: `/reservations/${about.id}` };
    case "property":
      return { column: "property", href: `/properties/${about.id}` };
    case "statement":
      return { column: "owner", href: `/owners/statements/${about.id}` };
  }
}

/** A month opens day by day. */
function monthWay(
  row: ReportRow,
  table: ReportTable,
  propertyId: string | null,
): { column: ColumnKey; href: string } | null {
  if (table.key !== "by_month") return null;
  const month = String(row.cells[table.columns.indexOf("month")]);
  const period = periodRange("this_month", LocalDate.parse(`${month}-01`));
  return {
    column: "month",
    href: reportHref("production_by_day", { preset: null, period, propertyId }),
  };
}

/**
 * The table of a report (spec 11 §11.3). It is one table on every screen: on a phone each row
 * becomes a card of its main columns, with their names in it, because fourteen columns side by
 * side cannot be read there. The roles are written out, since a table drawn as a grid is no table
 * any more to a screen reader.
 */
export function ReportRows({
  table,
  language,
  name,
  order,
  propertyId = null,
  wide = false,
  framed = true,
  testId,
}: {
  table: ReportTable;
  language: ReportLanguage;
  /** What the table is called, for somebody who hears it. */
  name: string;
  order?: TableOrder;
  propertyId?: string | null;
  /** Every column on a phone too. */
  wide?: boolean;
  /** False in a card, which has a frame already. */
  framed?: boolean;
  testId?: string;
}) {
  const { columns } = table;
  const { brief } = REPORTS[table.key];
  const title = titleOf(columns);
  const say = reportWords(language);
  const texts = (row: ReportRow): string[] =>
    columns.map((c, i) => cellText(columnKind(c), row.cells[i] ?? null, row.currency, language));

  const line = (row: ReportRow, cells: ReadonlyArray<string | null>, total: boolean) => {
    const way = total ? null : (wayTo(row, table) ?? monthWay(row, table, propertyId));
    // a line of totals is named by its word, in the first column that adds nothing up
    const named = total ? (columns[cells.indexOf(say.total)] ?? title) : title;
    return columns.map((c, i) => {
      const text = cells[i] ?? "";
      const figure = isFigure(columnKind(c));
      const Cell = c === named ? "th" : "td";
      const main = wide || c === "currency" || c === way?.column || brief.includes(c);
      return (
        <Cell
          key={c}
          role={c === named ? "rowheader" : "cell"}
          scope={c === named ? "row" : undefined}
          data-label={columnName(c, language)}
          className={cn(
            "border-b border-border/70 px-3 py-2.5 text-start align-top font-normal",
            "phone:flex phone:min-w-0 phone:flex-col phone:border-0 phone:p-0",
            figure && "tabular-nums md:text-end",
            columnKind(c) === "text" ? "wrap-anywhere md:min-w-36" : "md:whitespace-nowrap",
            total && "bg-surface-secondary font-semibold",
            c === named
              ? "sticky start-0 z-1 phone:static phone:order-first phone:col-span-2 phone:font-semibold"
              : "phone:before:text-xs phone:before:font-normal phone:before:text-muted phone:before:content-[attr(data-label)]",
            c === named && !total && "bg-surface",
            (!main || text === "") && "phone:hidden",
            c === "change" && text.startsWith("−") && "text-danger",
          )}
        >
          {way?.column === c && text ? (
            <Link
              href={way.href}
              // the whole card is the target on a phone
              className="font-medium text-foreground underline decoration-border underline-offset-3 hover:decoration-accent phone:after:absolute phone:after:inset-0"
            >
              <bdi>{text}</bdi>
            </Link>
          ) : (
            <bdi>{text}</bdi>
          )}
        </Cell>
      );
    });
  };

  const row =
    "phone:relative phone:grid phone:grid-cols-2 phone:gap-x-4 phone:gap-y-2 phone:border-b phone:border-border/70 phone:px-4 phone:py-3.5 md:hover:bg-surface-secondary/60";
  return (
    <div
      className={cn(
        "overflow-x-auto bg-surface print:overflow-visible print:rounded-none print:border-0",
        framed && "rounded-card border border-border",
      )}
    >
      <table
        role="table"
        aria-label={name}
        data-testid={testId}
        className="w-full border-collapse text-sm text-foreground phone:block print:text-[8.5pt]"
      >
        <thead
          role="rowgroup"
          className={cn("text-xs text-muted phone:sr-only", framed && "bg-surface-secondary")}
        >
          <tr role="row">
            {columns.map((c) => {
              const now = order?.now?.column === c ? order.now : null;
              const figure = isFigure(columnKind(c));
              return (
                <th
                  key={c}
                  role="columnheader"
                  scope="col"
                  aria-sort={now ? (now.down ? "descending" : "ascending") : undefined}
                  className={cn(
                    "border-b border-border px-3 py-2.5 align-bottom font-semibold",
                    figure ? "text-end" : "text-start",
                    c === title && "sticky start-0 z-1",
                    c === title && (framed ? "bg-surface-secondary" : "bg-surface"),
                    now && "text-foreground",
                  )}
                >
                  {order ? (
                    <Link
                      href={order.to(nextSort(c, order.now))}
                      scroll={false}
                      className={cn(
                        "group/sort inline-flex items-end gap-1 hover:text-foreground",
                        // the arrow stands on the other side of a figure, whose end is what lines up
                        figure && "flex-row-reverse",
                      )}
                    >
                      {columnName(c, language)}
                      <span
                        aria-hidden="true"
                        className={cn(
                          "print:hidden",
                          !now && "opacity-0 group-hover/sort:opacity-60",
                        )}
                      >
                        {(now ?? nextSort(c, null)).down ? "↓" : "↑"}
                      </span>
                    </Link>
                  ) : (
                    columnName(c, language)
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody role="rowgroup" className="phone:block">
          {table.rows.map((r, i) => (
            <tr key={i} role="row" className={row} data-testid="report-row">
              {line(r, texts(r), false)}
            </tr>
          ))}
        </tbody>
        {table.totals.length > 0 ? (
          // once at the end, not under every page of paper
          <tfoot role="rowgroup" className="phone:block print:table-row-group">
            {table.totals.map((r, i) => (
              <tr key={i} role="row" className={cn(row, "bg-surface-secondary")}>
                {line(
                  r,
                  totalCells(
                    texts(r).map((x) => x || null),
                    say.total,
                  ),
                  true,
                )}
              </tr>
            ))}
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
