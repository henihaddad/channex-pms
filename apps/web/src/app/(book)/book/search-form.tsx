import type React from "react";
import { Checkbox, DateInput, Input, cn } from "@/components/ui";

export interface SearchParams {
  arrival?: string;
  departure?: string;
  adults?: string;
  children?: string;
  pets?: string;
  promo?: string;
  /** Amenities a place must have. Never "attributes": a form field of that name hides the form's own. */
  with?: string | string[];
  /** What `with` was called; links with it still work. */
  attributes?: string | string[];
  town?: string;
  embed?: string;
  error?: string;
}

/** The amenities a search asks for. */
export const wanted = (sp: SearchParams): string[] =>
  [sp.with ?? [], sp.attributes ?? []]
    .flat()
    .flatMap((a) => a.split(","))
    .filter(Boolean);

const bare =
  "h-7 min-h-0 rounded-none border-0 bg-transparent px-0 text-[15px] font-semibold shadow-none focus:border-0 focus-visible:ring-0";

/** One soft cell of the search pill: a small label over a borderless control. */
function Cell({
  label,
  htmlFor,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-[14px] bg-background px-4 py-2.5 focus-within:ring-2 focus-within:ring-accent/30",
        className,
      )}
    >
      <label htmlFor={htmlFor} className="text-xs font-semibold text-muted">
        {label}
      </label>
      {children}
    </div>
  );
}

/** Something few people need, behind its name; open it takes the whole line under the names. */
function More({
  label,
  open,
  testId,
  children,
}: {
  label: string;
  open: boolean;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <details className="group open:order-1 open:w-full" open={open}>
      <summary
        className="inline-flex min-h-8.5 cursor-pointer list-none items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-[13px] font-semibold text-foreground hover:bg-default pointer-coarse:min-h-11"
        data-testid={testId}
      >
        {label}
        <span aria-hidden="true" className="text-muted group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

/**
 * The search pill (spec 10 §10.3): a plain GET form, so it works without JavaScript,
 * deep-links, and keeps one tab stop per field (BE-10). Dates and guests are what everybody
 * fills in; a promo code and the filters wait under it, for those who look for them. The filters
 * work without dates, so none of the fields is required.
 */
export function SearchForm({
  action,
  sp,
  labels,
  filters = [],
}: {
  action: string;
  sp: SearchParams & { org?: string };
  labels: Record<
    | "dates"
    | "arrival"
    | "departure"
    | "guests"
    | "adults"
    | "children"
    | "promo"
    | "haveCode"
    | "search"
    | "attributes",
    string
  > & { adultCount: (n: number) => string; childCount: (n: number) => string };
  /** What some places have and others do not, as the guest reads it. */
  filters?: ReadonlyArray<{ value: string; label: string; picked: boolean }>;
}) {
  const picked = filters.filter((f) => f.picked).length;
  const adults = Number(sp.adults ?? 2);
  const children = Number(sp.children ?? 0);
  return (
    <form
      action={action}
      method="get"
      role="search"
      aria-label={labels.search}
      className="flex flex-col gap-3"
      data-testid="search"
    >
      <div className="flex flex-wrap items-stretch gap-1.5 rounded-[20px] border border-border bg-surface p-2.5 shadow-[0_12px_32px_rgba(20,23,22,0.06)]">
        {sp.embed ? <input type="hidden" name="embed" value="1" /> : null}
        {sp.org ? <input type="hidden" name="org" value={sp.org} /> : null}
        {sp.town ? <input type="hidden" name="town" value={sp.town} /> : null}
        <Cell label={labels.dates} htmlFor="date-arrival" className="flex-[1_1_260px]">
          <span className="flex items-center gap-2">
            <DateInput
              name="arrival"
              defaultValue={sp.arrival}
              aria-label={labels.arrival}
              className={cn(bare, "w-auto min-w-0 flex-1")}
            />
            <span aria-hidden="true" className="text-muted rtl:-scale-x-100">
              →
            </span>
            <DateInput
              name="departure"
              defaultValue={sp.departure}
              aria-label={labels.departure}
              className={cn(bare, "w-auto min-w-0 flex-1")}
            />
          </span>
        </Cell>
        <Cell label={labels.guests} htmlFor="adults" className="flex-[1_1_220px]">
          <span className="flex items-center gap-2">
            <select
              id="adults"
              name="adults"
              defaultValue={String(adults)}
              aria-label={labels.adults}
              className={cn(bare, "min-w-0 flex-1 appearance-none")}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {labels.adultCount(n)}
                </option>
              ))}
            </select>
            <select
              name="children"
              defaultValue={String(children)}
              aria-label={labels.children}
              className={cn(bare, "min-w-0 flex-1 appearance-none font-medium text-muted")}
            >
              {Array.from({ length: 9 }, (_, i) => i).map((n) => (
                <option key={n} value={n}>
                  {labels.childCount(n)}
                </option>
              ))}
            </select>
          </span>
        </Cell>
        <button
          type="submit"
          className="inline-flex min-h-12 flex-[0_0_auto] items-center justify-center gap-2 rounded-[14px] bg-accent px-6 text-[15px] font-bold text-accent-foreground hover:bg-accent/90 max-sm:w-full sm:min-w-[150px]"
          data-testid="search-submit"
        >
          <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true" fill="none">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.8" />
            <path
              d="m10.5 10.5 3 3"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          {labels.search}
        </button>
      </div>
      <div className="flex flex-wrap items-start gap-2 text-sm">
        {filters.length > 0 ? (
          <More label={`${labels.attributes}${picked > 0 ? ` · ${picked}` : ""}`} open={picked > 0}>
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <legend className="sr-only">{labels.attributes}</legend>
              {filters.map((f) => (
                <Checkbox key={f.value} name="with" value={f.value} defaultChecked={f.picked}>
                  {f.label}
                </Checkbox>
              ))}
            </fieldset>
          </More>
        ) : null}
        <More label={labels.haveCode} open={Boolean(sp.promo)} testId="open-promo">
          <Input
            name="promo"
            defaultValue={sp.promo}
            autoComplete="off"
            aria-label={labels.promo}
            className="w-56 uppercase"
          />
        </More>
      </div>
    </form>
  );
}
