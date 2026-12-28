import type { Quote } from "@pms/core";
import { cn } from "@/components/ui";

export interface QuoteWords {
  /** "3 nights" */
  nights: string;
  /** What an extra costs that the price includes for free. */
  included: string;
  vat: string;
  cityTax: string;
  total: string;
  /** What is paid when the guest says yes, the word when that is nothing, and what is left. */
  now: string;
  nothing: string;
  later: string;
  /** Read out before a price that is crossed out. */
  insteadOf: string;
}

/**
 * The lines of a quote (spec 10 §10.5b), the same for the host who writes it and the guest who
 * gets it. A price of the booking site is crossed out only when the guest would really pay it.
 */
export function QuoteSums({
  quote: q,
  listMinor = null,
  words: w,
  money,
  testId = "quote-sums",
}: {
  quote: Quote;
  /** What the booking site asks for the same nights, while a guest could really pay it there. */
  listMinor?: number | null;
  words: QuoteWords;
  money: (minor: number) => string;
  testId?: string;
}) {
  const dearer = listMinor !== null && listMinor > q.roomMinor ? listMinor : null;
  const line = "flex items-baseline justify-between gap-4 py-1.5";
  const taxes: Array<[string, number]> = [
    [w.vat, q.vatMinor],
    [w.cityTax, q.cityTaxMinor],
  ];
  return (
    <dl className="flex flex-col text-sm" data-testid={testId}>
      <div className={line} data-line="nights">
        <dt>{w.nights}</dt>
        <dd className="flex flex-wrap justify-end gap-x-2 tabular-nums">
          {dearer === null ? null : (
            <s className="text-muted" data-testid="list-price">
              <span className="sr-only">{w.insteadOf} </span>
              {money(dearer)}
            </s>
          )}
          <span>{money(q.roomMinor)}</span>
        </dd>
      </div>
      {q.extras.map((e) => (
        <div key={e.id} className={line} data-line="extra">
          <dt>
            <bdi>{e.name}</bdi>
            {e.quantity > 1 ? <bdi dir="ltr"> × {e.quantity}</bdi> : null}
          </dt>
          <dd className={cn("tabular-nums", e.amountMinor === 0 && "font-semibold text-accent")}>
            {e.amountMinor === 0 ? w.included : money(e.amountMinor)}
          </dd>
        </div>
      ))}
      {taxes.map(([label, minor]) =>
        minor > 0 ? (
          <div key={label} className={line} data-line="tax">
            <dt>{label}</dt>
            <dd className="tabular-nums">{money(minor)}</dd>
          </div>
        ) : null,
      )}
      <div
        className="mt-1.5 flex items-baseline justify-between gap-4 border-t border-border pt-3 pb-1 text-base font-bold"
        data-line="total"
      >
        <dt>{w.total}</dt>
        <dd className="tabular-nums">{money(q.totalMinor)}</dd>
      </div>
      <div className={line} data-line="now">
        <dt>{w.now}</dt>
        <dd className="font-semibold tabular-nums">
          {q.dueNowMinor === 0 ? w.nothing : money(q.dueNowMinor)}
        </dd>
      </div>
      {q.dueNowMinor > 0 && q.dueNowMinor < q.totalMinor ? (
        <div className={cn(line, "text-muted")} data-line="later">
          <dt>{w.later}</dt>
          <dd className="tabular-nums">{money(q.totalMinor - q.dueNowMinor)}</dd>
        </div>
      ) : null}
    </dl>
  );
}
