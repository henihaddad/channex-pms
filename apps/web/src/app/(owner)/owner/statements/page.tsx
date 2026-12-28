import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { periodName } from "@pms/jobs";
import { Card, PageTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { capital, money } from "@/lib/format";
import { loadPortalStatements } from "../portal.actions";
import { StatementState } from "../statement-state";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.statements") };
}

/** Every statement, newest first (spec 17 §17.5; persona: the owner). */
export default async function OwnerStatements() {
  const [t, locale] = await Promise.all([getTranslations("owner"), getLocale()]);
  const rows = await guard(() => loadPortalStatements());
  return (
    <div className="space-y-4">
      <PageTitle>{t("nav.statements")}</PageTitle>
      <p className="text-sm text-muted">{t("statementsHint")}</p>
      <Card>
        {rows.length === 0 ? <p className="text-sm text-muted">{t("noStatements")}</p> : null}
        <ul className="flex flex-col divide-y divide-border">
          {rows.map((s) => (
            <li key={s.id} data-testid="owner-statement">
              <Link
                className="-mx-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl px-2 py-3 hover:bg-surface-secondary"
                href={`/owner/statements/${s.id}`}
              >
                <span className="min-w-0">
                  <span className="block font-semibold">
                    {capital(periodName(s.periodFrom, s.periodTo, locale), locale)}
                  </span>
                  <span className="block truncate text-sm text-muted">
                    <bdi>{s.propertyTitle}</bdi>
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <StatementState s={s} />
                  <span className="font-semibold tabular-nums">
                    {money(Number(s.totals.netDue ?? 0), s.currency, locale)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
