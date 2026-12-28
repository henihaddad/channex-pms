import { getLocale, getTranslations } from "next-intl/server";
import { Dots } from "@/components/dots";
import { Card, PageTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { day, money } from "@/lib/format";
import { loadPortalExpenses } from "../portal.actions";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.expenses") };
}

/** Everything billed to the owner, with the receipt where there is one (spec 17 §17.5). */
export default async function OwnerExpenses() {
  const [t, te, locale] = await Promise.all([
    getTranslations("owner"),
    getTranslations("expenses"),
    getLocale(),
  ]);
  const rows = await guard(() => loadPortalExpenses());
  return (
    <div className="space-y-4">
      <PageTitle>{t("nav.expenses")}</PageTitle>
      <p className="text-sm text-muted">{t("expensesHint")}</p>
      <Card>
        {rows.length === 0 ? <p className="text-sm text-muted">{t("noExpenses")}</p> : null}
        <ul className="flex flex-col text-sm">
          {rows.map((e) => (
            <li
              key={e.id}
              className="flex items-start justify-between gap-4 border-t border-border py-3 first:border-t-0"
              data-testid="owner-expense"
            >
              <div className="flex min-w-0 flex-col items-start gap-1">
                <p className="font-semibold text-foreground" dir="auto">
                  {e.description}
                </p>
                <p className="text-xs text-muted">
                  <Dots
                    parts={[
                      day(e.date, locale),
                      e.propertyTitle,
                      te(`category.${e.category}`),
                      e.vendor,
                    ]}
                  />
                </p>
                {e.receipt === "kept" ? (
                  <a
                    href={`/owner/receipts/${e.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-accent hover:underline"
                    data-testid="owner-receipt"
                  >
                    {t("receipt")}
                  </a>
                ) : null}
              </div>
              <span className="font-semibold whitespace-nowrap tabular-nums">
                {money(e.amountMinor, e.currency, locale)}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
