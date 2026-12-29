import { getLocale, getTranslations } from "next-intl/server";
import { cellText, changeBps, ratioBps } from "@pms/core";
import { Card, Stat } from "@/components/ui";
import { figure, roughMoney, share as exactShare, signed } from "@/lib/format";
import type { OverviewPage } from "./reports.actions";

const TOP = ["occupancy", "adr", "revpar", "revenue", "lead_time"] as const;
const MORE = [
  "direct_share",
  "alos",
  "cancellation_rate",
  "trevpar",
  "net_adr",
  "commission",
] as const;
type Name = (typeof TOP)[number] | (typeof MORE)[number];

/**
 * The numbers a portfolio is steered by (spec 11 §11.1), in words, each against the same number of
 * days before. Nothing is compared while days of the stretch are still to come: they are not sold
 * yet, and it would look like a loss.
 */
export async function Numbers({ page }: { page: OverviewPage }) {
  const [t, locale] = await Promise.all([getTranslations("reports"), getLocale()]);
  const { kpis: k } = page.numbers;
  const { period } = page.address;
  const { current: now, previous: before } = k;
  const over = !period.end.isAfter(page.place.today.plusDays(1));
  const share = (bps: number | null) => cellText("share", bps, null, page.language) || "—";
  const amount = (minor: number | null) =>
    minor === null ? "—" : roughMoney(minor, k.currency, locale);

  const against = (change: string | null): string => {
    if (!over) return t("soFar");
    return change === null ? t("noBefore") : t("vsBefore", { change, n: period.nights() });
  };
  /** To a tenth of a percent: 1234 basis points are "+12.3%". */
  const grown = (read: (x: typeof now) => number | null) => {
    const bps = before && changeBps(read(now), read(before));
    if (bps === null) return against(null);
    const tenths = Math.round(bps / 10) * 10;
    return against(signed(tenths, exactShare(Math.abs(tenths), locale), locale));
  };
  const points = (): string => {
    if (now.occupancyBps === null || !before || before.occupancyBps === null) return against(null);
    const count = Math.round((now.occupancyBps - before.occupancyBps) / 10) / 10;
    const n = signed(count, figure(Math.abs(count), locale), locale);
    return against(t("numbers.points", { n, count }));
  };

  const shown: Record<Name, [value: string, hint?: string]> = {
    occupancy: [share(now.occupancyBps), points()],
    adr: [amount(now.adrMinor), grown((x) => x.adrMinor)],
    revpar: [amount(now.revparMinor), grown((x) => x.revparMinor)],
    revenue: [amount(now.roomRevenueMinor), grown((x) => x.roomRevenueMinor)],
    lead_time:
      k.leadTimeMedianDays === null
        ? ["—"]
        : [t("numbers.days", { n: Math.round(k.leadTimeMedianDays) }), t("numbers.halfEarlier")],
    direct_share: [share(now.directShareBps)],
    cancellation_rate: [share(now.cancellationRateBps)],
    alos: [k.alos === null ? "—" : t("numbers.nights", { n: k.alos })],
    trevpar: [amount(now.trevparMinor)],
    net_adr: [amount(now.netAdrMinor)],
    commission: [
      amount(now.commissionMinor),
      now.commissionMinor > 0
        ? t("numbers.ofRevenue", {
            share: share(ratioBps(now.commissionMinor, now.roomRevenueMinor)),
          })
        : undefined,
    ],
  };
  const tile = (name: Name) => (
    <Stat
      key={name}
      label={t(`numbers.${name}`)}
      value={shown[name][0]}
      hint={shown[name][1]}
      testId={`kpi-${name}`}
    />
  );
  const fold = "w-fit cursor-pointer text-sm font-semibold text-accent select-none";
  return (
    <section className="flex flex-col gap-3" aria-label={t("numbersTitle")}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="reports-kpis">
        {TOP.map((name) => tile(name))}
      </div>
      <details className="print:not-open:hidden">
        <summary className={fold}>{t("more")}</summary>
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-3">
          {MORE.map((name) => tile(name))}
        </div>
      </details>
      <details className="print:not-open:hidden">
        <summary className={fold}>{t("meaningTitle")}</summary>
        <Card className="mt-3">
          <dl className="grid gap-x-8 gap-y-4 text-sm lg:grid-cols-2">
            {[...TOP, ...MORE].map((name) => (
              <div key={name}>
                <dt className="font-semibold text-foreground">{t(`numbers.${name}`)}</dt>
                <dd className="mt-0.5 leading-relaxed text-muted">{t(`meaning.${name}`)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </details>
    </section>
  );
}
