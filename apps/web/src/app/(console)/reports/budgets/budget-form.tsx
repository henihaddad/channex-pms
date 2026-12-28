"use client";

import { useActionState, useState } from "react";
import { Money } from "@pms/core";
import { Alert, Button, FieldError, Input, KeptForm, SubmitButton, Unit } from "@/components/ui";
import { decimalToMinor, minorToDecimal, percentToBps } from "@/lib/amounts";
import { roughMoney } from "@/lib/format";
import type { BudgetAnswer, BudgetMonth } from "@/server/budgets";

/** The budget of a month from what it earned the year before, in whole units of the currency. */
function grownBudget(earnedMinor: number, percentBps: number, currency: string): string {
  const unit = 10 ** Money.exponent(currency);
  const units = Math.round((earnedMinor * (10_000 + percentBps)) / (10_000 * unit));
  return minorToDecimal(units * unit, currency);
}

/** Twelve months to fill in, with what they brought before beside them and their sum below. */
export function BudgetForm({
  action,
  propertyId,
  currency,
  locale,
  year,
  months,
  labels,
}: {
  action: (prev: BudgetAnswer, fd: FormData) => Promise<BudgetAnswer>;
  propertyId: string;
  currency: string;
  locale: string;
  year: number;
  months: ReadonlyArray<BudgetMonth & { name: string }>;
  labels: {
    month: string;
    earned: string;
    booked: string;
    budget: string;
    /** With `{month}` in it. */
    budgetOf: string;
    whole: string;
    fill: string;
    fillPercent: string;
    fillNow: string;
    save: string;
    saving: string;
  };
}) {
  const [answer, act] = useActionState(action, {});
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(months.map((m) => [m.month, minorToDecimal(m.budgetMinor, currency)])),
  );
  const [more, setMore] = useState("5");
  const percent = percentToBps(more);
  const amount = (minor: number | null) =>
    minor === null ? "—" : roughMoney(minor, currency, locale);
  /** The year of what is known of it; nothing known is not zero. */
  const sum = (read: (m: (typeof months)[number]) => number | null | undefined): number | null => {
    const known = months.map(read).filter((minor) => minor !== null && minor !== undefined);
    return known.length > 0 ? known.reduce((a, minor) => a + minor, 0) : null;
  };
  const fillable = months.some((m) => !typed[m.month]?.trim() && m.earnedMinor);
  const fill = () =>
    setTyped((now) => ({
      ...now,
      ...Object.fromEntries(
        months
          .filter((m) => !now[m.month]?.trim() && m.earnedMinor)
          .map((m) => [m.month, grownBudget(m.earnedMinor!, percent ?? 0, currency)]),
      ),
    }));
  // four columns do not fit on a phone: there each month stands on two lines
  const line =
    "grid grid-cols-2 items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(7rem,1fr)_8rem_8rem_12rem]";
  return (
    <KeptForm action={act} className="flex flex-col gap-4" data-testid="budget-form">
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="year" value={year} />
      {fillable ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <label htmlFor="budget-more">{labels.fill}</label>
          <Unit unit="%" className="w-24">
            <Input
              id="budget-more"
              value={more}
              inputMode="decimal"
              aria-label={labels.fillPercent}
              aria-invalid={percent === undefined || undefined}
              onChange={(e) => setMore(e.target.value)}
              className="pe-9 tabular-nums"
            />
          </Unit>
          <Button
            variant="secondary"
            onClick={fill}
            disabled={percent === undefined}
            data-testid="fill-budgets"
          >
            {labels.fillNow}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col">
        <div
          className={`${line} border-b border-border pb-2 text-xs font-semibold text-muted max-sm:hidden`}
          aria-hidden="true"
        >
          <span>{labels.month}</span>
          <span className="text-end">{labels.earned}</span>
          <span className="text-end">{labels.booked}</span>
          <span>{labels.budget}</span>
        </div>
        {months.map((m) => {
          const id = `budget-${m.month}`;
          const wrong = answer.month === m.month;
          return (
            <div key={m.month} className={`${line} border-b border-border/70 py-2.5 text-sm`}>
              <label htmlFor={id} className="font-semibold text-foreground">
                {m.name}
              </label>
              <span className="text-end text-muted tabular-nums max-sm:order-3 max-sm:text-start max-sm:text-xs">
                <span className="sm:sr-only">{labels.earned} </span>
                {amount(m.earnedMinor)}
              </span>
              <span className="text-end text-muted tabular-nums max-sm:order-4 max-sm:text-xs">
                <span className="sm:sr-only">{labels.booked} </span>
                {amount(m.bookedMinor)}
              </span>
              <span className="max-sm:order-2">
                <Unit unit={currency}>
                  <Input
                    id={id}
                    name={m.month}
                    value={typed[m.month] ?? ""}
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={labels.budgetOf.replace("{month}", m.name)}
                    aria-invalid={wrong || undefined}
                    aria-describedby={wrong ? `${id}-err` : undefined}
                    onChange={(e) => {
                      const { value } = e.target;
                      setTyped((now) => ({ ...now, [m.month]: value }));
                    }}
                    className="pe-14 tabular-nums"
                    data-testid={`budget-${m.month}`}
                  />
                </Unit>
                {wrong ? <FieldError id={`${id}-err`}>{answer.error}</FieldError> : null}
              </span>
            </div>
          );
        })}
        <div className={`${line} pt-3 text-sm font-semibold text-foreground`}>
          <span>{labels.whole}</span>
          <span className="text-end tabular-nums max-sm:hidden">
            {amount(sum((m) => m.earnedMinor))}
          </span>
          <span className="text-end tabular-nums max-sm:hidden">
            {amount(sum((m) => m.bookedMinor))}
          </span>
          <output className="tabular-nums sm:ps-3.5" data-testid="budget-sum">
            {amount(sum((m) => decimalToMinor(typed[m.month] ?? "", currency)))}
          </output>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel={labels.saving} testId="save-budgets">
          {labels.save}
        </SubmitButton>
      </div>
      {answer.ok ? (
        <Alert tone="success" data-testid="budgets-saved">
          {answer.ok}
        </Alert>
      ) : null}
    </KeptForm>
  );
}
