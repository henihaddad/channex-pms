import {
  columnKind,
  columnName,
  isFigure,
  LocalDate,
  periodRange,
  REPORTS,
  reportWords,
  rowTexts,
  totalTexts,
  type AccountLanguage,
  type ColumnKey,
  type ReportRow,
  type ReportTable,
} from "@pms/core";
import Link from "@/components/link";
import { cn, Table, TBody, Td, Th, THead, Tr } from "@/components/ui";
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
      rows: table.rows.map((r) => row(r)),
      totals: table.totals.map((r) => row(r)),
    },
    empty: table.columns.filter((_, at) => !kept[at]),
  };
}

/** Where a row leads, and the column to press. */
interface Way {
  column: ColumnKey;
  href: string;
}

function wayTo(row: ReportRow, { key, columns }: ReportTable, propertyId: string | null) {
  const { about } = row;
  if (key === "by_month") {
    // a month opens day by day
    const month = String(row.cells[columns.indexOf("month")]);
    const period = periodRange("this_month", LocalDate.parse(`${month}-01`));
    const href = reportHref("production_by_day", { preset: null, period, propertyId });
    return { column: "month", href } satisfies Way;
  }
  switch (about?.kind) {
    case "reservation":
      return {
        column: columns.includes("guest") ? "guest" : "reference",
        href: `/reservations/${about.id}`,
      } satisfies Way;
    case "property":
      return { column: "property", href: `/properties/${about.id}` } satisfies Way;
    case "statement":
      return { column: "owner", href: `/owners/statements/${about.id}` } satisfies Way;
    default:
      return null;
  }
}

/**
 * The table of a report (spec 11 §11.3). On a phone each row is a card of its main columns, with
 * their names in it, because fourteen columns side by side cannot be read there.
 */
export function ReportRows({
  table,
  language,
  name,
  order,
  propertyId = null,
  wide = false,
  testId,
}: {
  table: ReportTable;
  language: AccountLanguage;
  /** What the table is called, for somebody who hears it. */
  name: string;
  order?: TableOrder;
  propertyId?: string | null;
  /** Every column on a phone too. */
  wide?: boolean;
  testId?: string;
}) {
  const { columns } = table;
  const { brief } = REPORTS[table.key];
  const title = titleOf(columns);
  const say = reportWords(language);

  const cells = (texts: readonly string[], named: ColumnKey, way: Way | null, total: boolean) =>
    columns.map((c, i) => {
      const text = texts[i] ?? "";
      const kind = columnKind(c);
      const opens = way?.column === c;
      const main = wide || c === "currency" || opens || brief.includes(c);
      const names = c === named;
      const card = names ? "title" : !main || text === "" ? "hide" : null;
      return (
        <Td
          key={c}
          {...(card ? { card } : { label: columnName(c, language) })}
          {...(names ? { role: "rowheader" } : {})}
          className={cn(
            "px-3",
            isFigure(kind) && "text-end tabular-nums",
            kind === "text" ? "wrap-anywhere sm:min-w-28" : "sm:whitespace-nowrap",
            names && "sticky start-0 z-1 max-sm:static max-sm:font-semibold print:static",
            names && (total ? "bg-surface-secondary" : "bg-surface"),
            total && "border-t border-t-border max-sm:border-t-0",
            c === "change" && text.includes("−") && "text-danger",
          )}
        >
          {opens && text ? (
            <Link
              href={way.href}
              data-row
              className="font-medium text-foreground underline decoration-border underline-offset-3 hover:decoration-accent max-sm:no-underline"
            >
              <bdi>{text}</bdi>
            </Link>
          ) : (
            <bdi>{text}</bdi>
          )}
        </Td>
      );
    });

  return (
    <Table
      cards="phone"
      dense
      aria-label={name}
      data-testid={testId}
      className="print:text-[8.5pt] print:[&_td]:py-1"
    >
      <THead>
        <Tr className="hover:bg-transparent">
          {columns.map((c) => {
            const now = order?.now?.column === c ? order.now : null;
            const figure = isFigure(columnKind(c));
            return (
              <Th
                key={c}
                scope="col"
                aria-sort={now ? (now.down ? "descending" : "ascending") : undefined}
                className={cn(
                  "px-3 align-bottom whitespace-normal",
                  figure && "text-end",
                  c === title && "sticky start-0 z-1 bg-surface-secondary print:static",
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
              </Th>
            );
          })}
        </Tr>
      </THead>
      <TBody>
        {table.rows.map((r, i) => (
          <Tr key={i} data-testid="report-row">
            {cells(
              rowTexts(table, r, columns, language),
              title,
              wayTo(r, table, propertyId),
              false,
            )}
          </Tr>
        ))}
      </TBody>
      {table.totals.length > 0 ? (
        <TBody>
          {table.totals.map((r, i) => {
            const texts = totalTexts(table, r, columns, language);
            // a line of totals is named by its word, in the first column that adds nothing up
            const named = columns[texts.indexOf(say.total)] ?? title;
            return (
              <Tr key={i} className="bg-surface-secondary font-semibold">
                {cells(texts, named, null, true)}
              </Tr>
            );
          })}
        </TBody>
      ) : null}
    </Table>
  );
}
