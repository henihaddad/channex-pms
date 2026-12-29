import { getLocale, getTranslations } from "next-intl/server";
import { cellText, channelBucket, reportWords } from "@pms/core";
import { Dotted } from "@/components/dotted";
import { BUCKET_COLOR, Columns, Donut, INKED } from "@/components/finance";
import Link from "@/components/link";
import { Card, cn } from "@/components/ui";
import { channelLabel, dayMonth, percent, roughMoney } from "@/lib/format";
import { reportHref } from "@/lib/report-address";
import type { OverviewPage } from "./reports.actions";

/** Channels beside the three with a colour of their own, told apart by shade and by name. */
const GREYS = ["#94a3b8", "#c4ccc9", "#64748b"] as const;
const colourOf = (channel: string, at: number): string => {
  const bucket = channelBucket(channel);
  return bucket === "other" ? GREYS[at % GREYS.length]! : BUCKET_COLOR[bucket];
};

/** Thirteen weeks of occupancy, and where the revenue came from (spec 11 §11.2). */
export async function Charts({ page }: { page: OverviewPage }) {
  const [t, locale] = await Promise.all([getTranslations("reports"), getLocale()]);
  const { language, address: a } = page;
  const say = reportWords(language);
  const { kpis: k, weeks } = page.numbers;
  const share = (bps: number | null) => cellText("share", bps, null, language) || "—";
  const amount = (minor: number) => roughMoney(minor, k.currency, locale);
  const channels = k.channels.filter((c) => c.revenueMinor > 0);
  const commission = k.channels.reduce((sum, c) => sum + c.commissionMinor, 0);
  const most = Math.max(1, ...weeks.map((w) => w.occupancyBps ?? 0));
  const more = (key: "production_by_day" | "channel_performance") => (
    <Link
      href={reportHref(key, { preset: a.preset, period: a.period, propertyId: a.propertyId })}
      className="text-sm font-semibold text-accent hover:underline print:hidden"
    >
      {say.reports[key].name}
    </Link>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)]">
      <Card
        className="break-inside-avoid"
        title={t("occupancyByWeek")}
        description={t("weeksHint")}
        actions={more("production_by_day")}
      >
        {weeks.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted">{t("noNights")}</p>
        ) : (
          <Columns
            testId="occupancy-by-week"
            height={236}
            columns={weeks.map((w) => ({
              label: dayMonth(w.monday, locale),
              caption: percent(w.occupancyBps === null ? null : w.occupancyBps / 10_000, {
                locale,
              }),
              value: w.occupancyBps ?? 0,
              max: most,
            }))}
          />
        )}
      </Card>
      <Card
        className="break-inside-avoid"
        title={t("revenueByChannel")}
        actions={more("channel_performance")}
      >
        {channels.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted">{t("noRevenue")}</p>
        ) : (
          <div
            className={cn(INKED, "flex flex-wrap items-center gap-x-5 gap-y-4")}
            data-testid="revenue-by-channel"
          >
            <Donut
              size={132}
              segments={channels.map((c, i) => ({
                shareBps: c.revenueShareBps ?? 0,
                color: colourOf(c.channel, i),
              }))}
            />
            {/* where the names and figures do not fit beside the ring, they stand under it */}
            <ul className="flex min-w-max flex-1 flex-col gap-2.5 text-sm">
              {channels.map((c, i) => (
                <li key={c.channel} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ background: colourOf(c.channel, i) }}
                      aria-hidden="true"
                    />
                    <bdi>{channelLabel(c.channel, say.direct)}</bdi>
                  </span>
                  <span className="font-semibold whitespace-nowrap tabular-nums">
                    <Dotted parts={[share(c.revenueShareBps), amount(c.revenueMinor)]} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {commission > 0 ? (
          <p className="mt-3 text-xs text-muted">
            {t("commissionPaid", { amount: amount(commission) })}
          </p>
        ) : null}
      </Card>
    </div>
  );
}
