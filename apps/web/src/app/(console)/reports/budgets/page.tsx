import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import Link from "@/components/link";
import { QuerySelect } from "@/components/nav-select";
import { Card, cn, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import type { Said } from "@/lib/report-address";
import { guard } from "@/server/guard";
import { loadBudgets } from "../reports.actions";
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
  const [said, t, tr] = await Promise.all([
    searchParams,
    getTranslations("reports.budgets"),
    getTranslations("reports"),
  ]);
  const { property, listings, year, thisYear, months } = await guard(() => loadBudgets(said));
  const years = [...new Set([thisYear - 1, thisYear, thisYear + 1, year])].sort((a, b) => a - b);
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
                  aria-current={y === year ? "page" : undefined}
                  className={cn(
                    "inline-flex h-8.5 items-center rounded-full px-3.5 text-[13px] font-semibold tabular-nums pointer-coarse:min-h-11",
                    y === year
                      ? "bg-foreground text-background"
                      : "border border-border bg-surface text-muted hover:text-foreground",
                  )}
                >
                  {String(y)}
                </Link>
              ))}
            </nav>
          </div>
          <Card title={<bdi>{property.title}</bdi>} contentClassName="max-w-3xl">
            <ClientMessages namespaces={["reports.budgets", "perPlace"]}>
              <BudgetForm
                // another listing or year is another form
                key={`${property.id} ${String(year)}`}
                propertyId={property.id}
                currency={property.currency}
                year={year}
                months={months}
              />
            </ClientMessages>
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
