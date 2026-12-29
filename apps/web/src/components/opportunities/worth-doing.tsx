import { getLocale, getTranslations } from "next-intl/server";
import { isNightKind } from "@pms/core";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card } from "@/components/ui";
import { worth, type Say } from "@/lib/opportunity-words";
import { guard } from "@/server/guard";
import { opportunityGroups, type SpottedGroup } from "@/server/opportunities";
import { withPermission } from "@/server/with-permission";

const load = withPermission<[], SpottedGroup[]>(
  "ari:update_restriction",
  { scope: "organization", audit: false },
  async (ctx) => (await opportunityGroups(ctx)).groups,
);

/** The best of them; the page has the rest. */
const SHOWN = 3;

/**
 * The best of Opportunities on Today (spec 11 §11.8), for those who can take one up: what would earn
 * more, apart from what is broken. Each line leads to its part of the page.
 */
export async function WorthDoing() {
  const [t, locale, groups] = await Promise.all([
    getTranslations("opportunities"),
    getLocale(),
    guard(() => load()),
  ]);
  if (groups.length === 0)
    return (
      <Card title={t("today.title")} data-testid="worth-doing">
        <p className="text-sm text-muted">{t("today.none")}</p>
      </Card>
    );
  return (
    <Card
      title={t("today.title")}
      data-testid="worth-doing"
      actions={
        <Link
          href="/calendar/opportunities"
          className="text-[13px] font-semibold text-accent hover:underline"
          data-testid="all-opportunities"
        >
          {t("today.all")}
        </Link>
      }
    >
      <ul className="flex flex-col">
        {groups.slice(0, SHOWN).map((g) => (
          <li
            key={g.kind}
            className="border-b border-border/70 py-2.5 text-sm first:pt-0 last:border-b-0 last:pb-0"
          >
            <Link
              href={`/calendar/opportunities#${g.kind}`}
              className="group flex items-start justify-between gap-3"
              data-testid={`worth-${g.kind}`}
            >
              <span className="min-w-0">
                <span className="block font-semibold group-hover:underline">
                  {t(`kind.${g.kind}.title`)}
                </span>
                <span className="block text-xs text-muted">
                  <Dotted
                    parts={[
                      t("places", { n: g.places }),
                      isNightKind(g.kind) ? t("nights", { n: g.nights }) : null,
                    ]}
                  />
                </span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums">
                {worth(g.kind, g.totals, t as unknown as Say, locale)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The same card while its search runs, at the size it usually has. */
export async function WorthDoingLoading() {
  const t = await getTranslations("opportunities.today");
  return (
    <Card title={t("title")} aria-busy="true">
      <div className="flex flex-col gap-3" aria-hidden="true">
        {Array.from({ length: SHOWN }, (_, i) => (
          <span key={i} className="h-9 animate-pulse rounded-lg bg-default" />
        ))}
      </div>
    </Card>
  );
}
