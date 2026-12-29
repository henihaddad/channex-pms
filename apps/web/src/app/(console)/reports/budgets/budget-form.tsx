"use client";

import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Money } from "@pms/core";
import { Button, FieldError, Figure } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { decimalToMinor, minorToDecimal, percentToBps } from "@/lib/amounts";
import { currencySign, monthLong, roughMoney } from "@/lib/format";
import type { BudgetMonth } from "@/server/budgets";
import { saveBudgetsAction } from "../reports.actions";

/** The budget of a month from what it earned the year before, in whole units of the currency. */
function grownBudget(earnedMinor: number, percentBps: number, currency: string): string {
  const unit = 10 ** Money.exponent(currency);
  const units = Math.round((earnedMinor * (10_000 + percentBps)) / (10_000 * unit));
  return minorToDecimal(units * unit, currency);
}

// four columns do not fit on a phone: there each month stands on two lines
const LINE =
  "grid grid-cols-2 items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(7rem,1fr)_8rem_8rem_12rem]";

/** Twelve months to fill in, with what they brought before beside them and their sum below. */
export function BudgetForm({
  propertyId,
  currency,
  year,
  months,
}: {
  propertyId: string;
  currency: string;
  year: number;
  months: readonly BudgetMonth[];
}) {
  const t = useTranslations("reports.budgets");
  const locale = useLocale();
  const { toast, busy, change } = useChange();
  const written = (list: readonly BudgetMonth[]): Record<string, string> =>
    Object.fromEntries(list.map((m) => [m.month, minorToDecimal(m.budgetMinor, currency)]));
  const [typed, setTyped] = useState(() => written(months));
  const [more, setMore] = useState("5");
  /** A month is only marked once somebody has tried to save it. */
  const [checked, setChecked] = useState(false);
  const percent = percentToBps(more);
  const before = String(year - 1);
  const amount = (minor: number | null) =>
    minor === null ? "—" : roughMoney(minor, currency, locale);
  const read = (m: BudgetMonth) => decimalToMinor(typed[m.month] ?? "", currency);
  /** The year of what is known of it; nothing known is not zero. */
  const sum = (of: (m: BudgetMonth) => number | null | undefined): number | null => {
    const known = months.map((m) => of(m)).filter((x) => x !== null && x !== undefined);
    return known.length > 0 ? known.reduce((a, minor) => a + minor, 0) : null;
  };
  const empty = months.filter((m) => !typed[m.month]?.trim() && m.earnedMinor);
  const fill = () =>
    setTyped((now) => ({
      ...now,
      ...Object.fromEntries(
        empty.map((m) => [m.month, grownBudget(m.earnedMinor ?? 0, percent ?? 0, currency)]),
      ),
    }));

  const save = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    const next = months.map((m) => ({ month: m.month, roomRevenueMinor: read(m) }));
    const bad = next.find((m) => m.roomRevenueMinor === undefined);
    if (bad) return document.getElementById(`budget-${bad.month}`)?.focus();
    const put = (list: typeof next) =>
      saveBudgetsAction({
        propertyId,
        months: list.map((m) => ({ ...m, roomRevenueMinor: m.roomRevenueMinor ?? null })),
      });
    const was = months.map((m) => ({ month: m.month, roomRevenueMinor: m.budgetMinor }));
    change(() => put(next), t("saved", { year: String(year) }), {
      back: async () => {
        await put(was);
        setTyped(written(months));
      },
    });
  };

  const sign = currencySign(currency, locale);
  return (
    <form onSubmit={save} className="flex flex-col gap-4" data-testid="budget-form">
      {empty.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <span>{t("fill", { year: before })}</span>
          <Figure
            label={t("fillPercent")}
            value={more}
            onChange={setMore}
            after="%"
            bad={percent === undefined}
            className="w-24"
          />
          <Button
            variant="secondary"
            onClick={fill}
            disabled={percent === undefined}
            data-testid="fill-budgets"
          >
            {t("fillNow")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col">
        <div
          className={`${LINE} border-b border-border pb-2 text-xs font-semibold text-muted max-sm:hidden`}
          aria-hidden="true"
        >
          <span>{t("month")}</span>
          <span className="text-end">{t("earned", { year: before })}</span>
          <span className="text-end">{t("now", { year: String(year) })}</span>
          <span>{t("budget")}</span>
        </div>
        {months.map((m) => {
          const id = `budget-${m.month}`;
          const name = monthLong(m.month, locale);
          const bad = checked && read(m) === undefined;
          return (
            <div key={m.month} className={`${LINE} border-b border-border/70 py-2.5 text-sm`}>
              <span className="font-semibold text-foreground first-letter:uppercase">{name}</span>
              <span className="text-end text-muted tabular-nums max-sm:order-3 max-sm:text-start max-sm:text-xs">
                <span className="sm:sr-only">{t("earned", { year: before })} </span>
                {amount(m.earnedMinor)}
              </span>
              <span className="text-end text-muted tabular-nums max-sm:order-4 max-sm:text-xs">
                <span className="sm:sr-only">{t("now", { year: String(year) })} </span>
                {amount(m.bookedMinor)}
              </span>
              <span className="max-sm:order-2">
                <Figure
                  id={id}
                  label={t("budgetOf", { month: name })}
                  value={typed[m.month] ?? ""}
                  onChange={(text) => setTyped((now) => ({ ...now, [m.month]: text }))}
                  before={sign}
                  bad={bad}
                  describedBy={bad ? `${id}-err` : undefined}
                  className="w-full"
                  testId={id}
                />
                {bad ? (
                  <FieldError id={`${id}-err`}>{t("unreadable", { currency })}</FieldError>
                ) : null}
              </span>
            </div>
          );
        })}
        <div className={`${LINE} pt-3 text-sm font-semibold text-foreground`}>
          <span>{t("whole")}</span>
          <span className="text-end tabular-nums max-sm:hidden">
            {amount(sum((m) => m.earnedMinor))}
          </span>
          <span className="text-end tabular-nums max-sm:hidden">
            {amount(sum((m) => m.bookedMinor))}
          </span>
          <output className="tabular-nums sm:ps-3" data-testid="budget-sum">
            {amount(sum((m) => read(m)))}
          </output>
        </div>
      </div>
      <div>
        <Button type="submit" disabled={busy} data-testid="save-budgets">
          {t("save")}
        </Button>
      </div>
      {toast}
    </form>
  );
}
