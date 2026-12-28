import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { Card, EmptyState, PageHeader, Stat, cn } from "@/components/ui";
import { guard } from "@/server/guard";
import { duration, percent } from "@/lib/format";
import { providerLabel } from "@/server/inbox";
import { loadKpi } from "../inbox.actions";

const PERIODS = [7, 30, 90];
/** The share of new messages Airbnb wants answered within a day (airbnb.com/help/article/829). */
const SUPERHOST = 0.9;

export async function generateMetadata() {
  const t = await getTranslations("inbox");
  return { title: t("kpi") };
}

/**
 * How long guests wait for a first answer (spec 09 §9.9), per place, channel and person, the
 * slowest first: where a second pair of eyes or an automatic answer would help. Persona: the
 * property manager, `guest_relations`.
 */
export default async function KpiPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("inbox");
  const locale = await getLocale();
  const days = PERIODS.find((d) => String(d) === sp.days) ?? 30;
  const kpi = await guard(() => loadKpi({ days }));
  const time = (m: number | null) => (m === null ? "—" : duration(m, locale));
  const share = (s: number | null) => (s === null ? "—" : percent(s, { locale }));
  const lists = [
    {
      title: t("kpiCols.property"),
      rows: kpi.byProperty.map((r) => ({ key: r.propertyId, name: r.title, ...r })),
    },
    {
      title: t("kpiCols.agent"),
      rows: kpi.byAgent.map((r) => ({
        ...r,
        key: r.agentId ?? (r.automatic ? "automatic" : "app"),
        name: r.name ?? t(r.automatic ? "kpiAutomatic" : "kpiInApp"),
      })),
    },
    {
      title: t("kpiCols.channel"),
      rows: kpi.byChannel.map((r) => ({ key: r.provider, name: providerLabel(r.provider), ...r })),
    },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("kpi")} description={t("kpiLead")} />
      <nav className="flex flex-wrap gap-2" aria-label={t("kpiPeriod")}>
        {PERIODS.map((d) => (
          <Link
            key={d}
            href={d === 30 ? "/inbox/kpi" : `/inbox/kpi?days=${String(d)}`}
            aria-current={d === days ? "true" : undefined}
            className={cn(
              "inline-flex h-8.5 items-center rounded-full px-3.5 text-[13px] font-semibold",
              d === days
                ? "bg-foreground text-background"
                : "border border-border bg-surface text-muted hover:text-foreground",
            )}
          >
            {t("kpiDays", { days: d })}
          </Link>
        ))}
      </nav>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("kpiTypical")}
          value={time(kpi.overall)}
          hint={t("kpiTypicalHint")}
          testId="kpi-overall"
        />
        <Stat label={t("kpiHour")} value={share(kpi.withinHour)} />
        <Stat
          label={t("kpiDay")}
          value={
            <span
              className={
                kpi.withinDay !== null && kpi.withinDay < SUPERHOST ? "text-warning" : undefined
              }
            >
              {share(kpi.withinDay)}
            </span>
          }
          hint={t("kpiDayHint", { pct: percent(SUPERHOST, { locale }) })}
        />
        <Stat
          label={t("kpiWaiting")}
          value={
            <span className={kpi.waitingLong > 0 ? "text-warning" : undefined}>{kpi.waiting}</span>
          }
          hint={t("kpiWaitingHint", { n: kpi.waitingLong })}
          href="/inbox"
          testId="kpi-waiting"
        />
      </div>
      {kpi.overall === null ? (
        <Card>
          <EmptyState title={t("kpiEmptyTitle")} description={t("kpiEmpty")} />
        </Card>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-3">
          {lists.map((l) => {
            const longest = Math.max(1, ...l.rows.map((r) => r.median ?? 0));
            return (
              <Card key={l.title} title={l.title}>
                <ul className="flex flex-col gap-3.5 text-sm">
                  {l.rows.map((r) => (
                    <li key={r.key} className="flex flex-col gap-1.5" data-testid="kpi-row">
                      <span className="flex items-baseline justify-between gap-3">
                        <bdi className="min-w-0 truncate font-medium">{r.name}</bdi>
                        <span className="shrink-0 font-semibold tabular-nums">
                          {time(r.median)}
                        </span>
                      </span>
                      <span className="flex items-center gap-3">
                        <span className="h-1.5 flex-1 rounded-full bg-default" aria-hidden="true">
                          <span
                            className="block h-full min-w-1.5 rounded-full bg-accent"
                            style={{ width: `${String(((r.median ?? 0) / longest) * 100)}%` }}
                          />
                        </span>
                        <span className="w-24 shrink-0 text-end text-xs text-muted">
                          {t("kpiAnswers", { n: r.n })}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
