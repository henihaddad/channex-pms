import { getLocale, getTranslations } from "next-intl/server";
import { cellText, reportLanguage } from "@pms/core";
import Link from "@/components/link";
import { QuerySelect } from "@/components/query-select";
import { Card, EmptyState, LinkButton, PageHeader, pillClasses } from "@/components/ui";
import type { Said } from "@/lib/report-address";
import { guard } from "@/server/guard";
import { loadBudgets, saveBudgetsAction } from "../reports.actions";
import { BudgetForm } from "./budget-form";

export async function generateMetadata() {
  const t = await getTranslations("reports.budgets");
  return { title: t("title") };
}

/**
 * Budgets (spec 11 §11.2b; personas: portfolio manager, bookkeeper): twelve months of one listing on
 * one page, beside what they brought the year before.
 */
export default async function BudgetsPage({ searchParams }: { searchParams: Promise<Said> }) {
  const [said, t, tr, locale] = await Promise.all([
    searchParams,
    getTranslations("reports.budgets"),
    getTranslations("reports"),
    getLocale(),
  ]);
  const { property, listings, year, thisYear, months } = await guard(() => loadBudgets(said));
  const language = reportLanguage(locale);
  const years = [...new Set([thisYear - 1, thisYear, thisYear + 1, year])].sort((a, b) => a - b);
  const before = String(year - 1);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} description={t("lead")} />
      {property ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {listings.length > 1 ? (
              <QuerySelect
                name="property"
                label={tr("property")}
                value={property.id}
                options={listings.map((l) => ({ value: l.id, label: l.title }))}
                className="w-full sm:w-64"
              />
            ) : null}
            <nav aria-label={t("year")} className="flex flex-wrap gap-2">
              {years.map((y) => (
                <Link
                  key={y}
                  href={`/reports/budgets?property=${property.id}&year=${String(y)}`}
                  className={pillClasses(y === year)}
                  aria-current={y === year ? "page" : undefined}
                >
                  {String(y)}
                </Link>
              ))}
            </nav>
          </div>
          <Card title={property.title} contentClassName="max-w-3xl">
            <BudgetForm
              // another listing or year is another form
              key={`${property.id} ${String(year)}`}
              action={saveBudgetsAction}
              propertyId={property.id}
              currency={property.currency}
              locale={locale}
              year={year}
              months={months.map((m) => ({
                ...m,
                name: cellText("month", m.month, null, language).replace(` ${String(year)}`, ""),
              }))}
              labels={{
                month: t("month"),
                earned: t("earned", { year: before }),
                booked: t("now", { year: String(year) }),
                budget: t("budget"),
                budgetOf: t.raw("budgetOf") as string,
                whole: t("whole"),
                fill: t("fill", { year: before }),
                fillPercent: t("fillPercent"),
                fillNow: t("fillNow"),
                save: t("save"),
                saving: t("saving"),
              }}
            />
          </Card>
        </>
      ) : (
        <Card>
          <EmptyState
            title={t("noProperty")}
            action={<LinkButton href="/properties/new">{t("addProperty")}</LinkButton>}
          />
        </Card>
      )}
    </div>
  );
}
