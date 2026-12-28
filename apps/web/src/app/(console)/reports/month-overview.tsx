import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { AnchorButton, Card, Chip, DataTable, SubmitButton } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadMonth, refreshRollupsAction } from "./reports.actions";
import { money as fmtMoney, moment, tenths } from "@/lib/format";
import { Kpi } from "./kpi";

/**
 * This month's KPIs and the property league table (spec 11 §11.2). They lived on Today; the
 * design canvas keeps Today to the day and puts occupancy, ADR and RevPAR on Reports.
 */
export async function MonthOverview({
  propertyId,
  mayExport,
}: {
  propertyId: string | null;
  mayExport: boolean;
}) {
  const t = await getTranslations("dashboard");
  const tr = await getTranslations("reports");
  const ts = await getTranslations("stays");
  const locale = await getLocale();
  const d = await guard(() => loadMonth({ propertyId }));
  const money = (minor: number | null, currency: string) => fmtMoney(minor, currency, locale);
  // plain words on the tile, the formula in the tooltip; the acronym stays in the formula
  const name = (k: string) => tr(`metric.${k}`);
  const how = (k: string) => tr(`metricHint.${k}`);
  const tile = { locale, vs: (change: string) => tr("vsPrevious", { pct: change }) };
  const pct = (bps: number | null) => (bps === null ? "—" : tenths(bps, locale));
  const m = d.month.current;
  const cur = d.month.currency;
  const fresh = d.month.freshness
    ? t("freshness", { at: moment(d.month.freshness, locale, d.zone) })
    : t("noRollup");
  const showFinance = d.role === "finance" || d.role === "portfolio" || d.role === "viewer";
  return (
    <>
      <Card
        title={t("thisMonth")}
        description={<span data-testid="freshness">{fresh}</span>}
        actions={
          <form action={refreshRollupsAction}>
            <SubmitButton variant="ghost" size="sm" testId="refresh-rollups">
              {t("refresh")}
            </SubmitButton>
          </form>
        }
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="month-kpis">
          <Kpi
            {...tile}
            label={name("occupancy")}
            value={pct(m.occupancyBps)}
            delta={d.month.previous.occupancyBps}
            current={m.occupancyBps}
            hint={how("occupancy")}
            testId="occupancy-mtd"
          />
          <Kpi
            {...tile}
            label={name("adr")}
            value={money(m.adrMinor, cur)}
            delta={d.month.previous.adrMinor}
            current={m.adrMinor}
            hint={how("adr")}
            testId="adr-mtd"
          />
          <Kpi
            {...tile}
            label={name("revpar")}
            value={money(m.revparMinor, cur)}
            delta={d.month.previous.revparMinor}
            current={m.revparMinor}
            hint={how("revpar")}
            testId="revpar-mtd"
          />
          <Kpi
            {...tile}
            label={name("revenueMtd")}
            value={money(m.roomRevenueMinor, cur)}
            delta={d.month.previous.roomRevenueMinor}
            current={m.roomRevenueMinor}
            hint={how("revenueMtd")}
          />
        </div>
        <details className="group mt-3">
          <summary className="cursor-pointer text-sm text-muted select-none hover:text-foreground">
            {t("allMetrics")}
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <Kpi
              {...tile}
              label={name("direct_share")}
              value={pct(m.directShareBps)}
              hint={how("direct_share")}
            />
            <Kpi
              {...tile}
              label={name("pickup")}
              value={ts("nights", { n: d.month.pickup7.nights })}
              hint={how("pickup")}
            />
            {showFinance ? (
              <>
                <Kpi
                  {...tile}
                  label={name("net_adr")}
                  value={money(m.netAdrMinor, cur)}
                  hint={how("net_adr")}
                />
                <Kpi
                  {...tile}
                  label={name("commission_cost")}
                  value={money(m.commissionMinor, cur)}
                  hint={how("commission_cost")}
                />
                <Kpi
                  {...tile}
                  label={name("trevpar")}
                  value={money(m.trevparMinor, cur)}
                  hint={how("trevpar")}
                />
              </>
            ) : null}
            <Kpi
              {...tile}
              label={name("cancellation_rate")}
              value={pct(m.cancellationRateBps)}
              hint={how("cancellation_rate")}
            />
            <Kpi
              {...tile}
              label={name("alos")}
              value={d.month.alos === null ? "—" : ts("nights", { n: d.month.alos })}
              hint={how("alos")}
            />
            <Kpi
              {...tile}
              label={name("pace")}
              value={d.month.pace.available ? pct(d.month.pace.deltaBps) : t("paceUnavailable")}
              hint={how("pace")}
              testId="pace"
            />
          </div>
        </details>
      </Card>

      {d.role === "portfolio" || d.role === "viewer" || d.role === "finance" ? (
        <Card
          title={t("league")}
          {...(mayExport
            ? {
                actions: (
                  <AnchorButton
                    size="sm"
                    href={`/api/v1/reports/kpi_summary.csv?from=${d.month.period.from}&to=${d.month.period.to}`}
                  >
                    {t("exportCsv")}
                  </AnchorButton>
                ),
              }
            : {})}
        >
          <DataTable
            testId="league-table"
            rowTestId="league-row"
            columns={[
              t("property"),
              { label: name("occupancy"), align: "end" },
              { label: name("adr"), align: "end" },
              { label: name("revpar"), align: "end" },
              { label: name("revenueMtd"), align: "end", card: "aside" },
              { label: t("budget"), align: "end" },
            ]}
            rowKey={(_, i) => d.league[i]!.propertyId}
            rows={d.league.map((p) => [
              <span
                key="t"
                className="inline-flex items-center gap-2"
                data-outlier={p.outlier ? "1" : "0"}
              >
                <Link
                  className="font-medium hover:underline"
                  href={`/reports?property=${p.propertyId}`}
                >
                  {p.title}
                </Link>
                {p.outlier ? (
                  <Chip color="danger" size="sm">
                    {t("outlier")}
                  </Chip>
                ) : null}
              </span>,
              pct(p.kpi.occupancyBps),
              money(p.kpi.adrMinor, p.currency),
              money(p.kpi.revparMinor, p.currency),
              money(p.kpi.roomRevenueMinor, p.currency),
              p.budgetRoomRevenueMinor === null ? "—" : money(p.budgetRoomRevenueMinor, p.currency),
            ])}
            dense
          />
        </Card>
      ) : null}
    </>
  );
}
