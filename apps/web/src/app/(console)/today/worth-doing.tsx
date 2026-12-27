import { getLocale, getTranslations } from "next-intl/server";
import { groupOpportunities, type OpportunityGroup } from "@pms/core";
import Link from "@/components/link";
import { Card } from "@/components/ui";
import { guard } from "@/server/guard";
import { scanFor } from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";
import { amounts } from "../opportunities/words";

const load = withPermission<[], OpportunityGroup[]>(
  "report:read",
  { scope: "organization", audit: false },
  async (ctx) => groupOpportunities((await scanFor(ctx)).opportunities),
);

/** Kinds whose sum means nothing by itself here: their own page says what it is. */
const NO_AMOUNT = ["rules"];
const SHOWN = 4;

/** The best of Opportunities on Today (spec 11 §11.8): what earns more, apart from what is broken. */
export async function WorthDoing() {
  const [t, locale, groups] = await Promise.all([
    getTranslations("opportunities"),
    getLocale(),
    guard(load),
  ]);
  if (groups.length === 0) return null;
  return (
    <Card
      title={t("today.title")}
      data-testid="worth-doing"
      actions={
        <Link
          href="/opportunities"
          className="text-xs font-semibold text-accent hover:underline"
          data-testid="all-opportunities"
        >
          {t("today.all")}
        </Link>
      }
    >
      <ul className="-my-1 flex flex-col">
        {groups.slice(0, SHOWN).map((g) => {
          const total = NO_AMOUNT.includes(g.kind) ? "" : amounts(g.totals, locale);
          const nights = g.items.reduce((n, o) => n + o.nights.length, 0);
          const listings = new Set(g.items.map((o) => o.propertyId)).size;
          return (
            <li key={g.kind} className="border-b border-border/70 last:border-b-0">
              <Link
                href={`/opportunities#${g.kind}`}
                className="group flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <span className="min-w-0">
                  <span className="block font-semibold group-hover:underline">
                    {t(`kind.${g.kind}.title`)}
                  </span>
                  <span className="block text-xs text-muted">
                    {[
                      g.kind === "unpaid"
                        ? t("today.guests", { n: g.items.length })
                        : t("listings", { n: listings }),
                      nights > 0 && g.kind !== "extend" ? t("nights", { n: nights }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {!total
                    ? null
                    : g.kind === "unpaid"
                      ? total
                      : g.kind.startsWith("channel")
                        ? t("aMonth", { amount: total })
                        : t("upTo", { amount: total })}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** The same card while its search runs, at the size it usually has. */
export async function WorthDoingLoading() {
  const t = await getTranslations("opportunities");
  return (
    <Card title={t("today.title")} aria-busy="true">
      <div className="flex flex-col gap-3" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-9 animate-pulse rounded-lg bg-default" />
        ))}
      </div>
    </Card>
  );
}
