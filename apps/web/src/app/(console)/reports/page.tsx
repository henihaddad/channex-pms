import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { channelBucket } from "@pms/core";
import { reportWindow } from "@pms/jobs";
import {
  AnchorButton,
  Card,
  DataTable,
  EmptyState,
  Field,
  FormRow,
  Input,
  Label,
  LinkButton,
  PageHeader,
  Select,
  Stat,
  SubmitButton,
} from "@/components/ui";
import { addDays } from "@/components/calendar-shared";
import { BUCKET_COLOR, Columns, Donut } from "@/components/finance";
import { channelLabel, dateThere, dayMonth, money, percent, signed } from "@/lib/format";
import { guard } from "@/server/guard";
import { MonthOverview } from "./month-overview";
import { OverviewFilters } from "./overview-filters";
import { ReportView, reportQuery } from "./report-view";
import {
  deleteScheduleAction,
  listReports,
  loadReportsOverview,
  runFinancialReport,
  runOperationalReport,
  saveBudgetAction,
} from "./reports.actions";

export async function generateMetadata() {
  const t = await getTranslations("reports");
  return { title: t("title") };
}

const isDay = (v: string | undefined): v is string => /^\d{4}-\d{2}-\d{2}$/.test(v ?? "");
const PERIODS = [7, 30, 90, 365] as const;
/** The reports the design puts on cards; the rest of the catalogue is one click further. */
const FEATURED = [
  "kpi_summary",
  "channel_performance",
  "daily_revenue",
  "owner_statement_register",
  "message_response",
  "pace_pickup",
  "booking_window",
] as const;

/**
 * Reports (spec 11 §11.2–11.3, design board "Reports"). It leads with the dictionary's KPIs
 * for a trailing window against the one before, occupancy by week and revenue by channel,
 * then the reports as cards. A card runs its report below with filters, CSV/PDF export and
 * an email schedule; this month's overview and the property league table follow.
 */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("reports");
  const locale = await getLocale();
  const days = PERIODS.find((p) => String(p) === sp.days) ?? 30;
  const [v, o] = await Promise.all([
    guard(() => listReports()),
    guard(() => loadReportsOverview({ days, propertyId: sp.property ?? null })),
  ]);
  const def = v.catalogue.find((r) => r.key === sp.key);
  // each report opens with the days that suit it; "until" is the last day counted, `to` the next
  const usual = reportWindow(def?.key ?? "", v.today, days);
  const asked = {
    from: isDay(sp.from) ? sp.from : usual.from,
    to: isDay(sp.until) ? addDays(sp.until, 1) : isDay(sp.to) ? sp.to : usual.to,
    date: isDay(sp.date) ? sp.date : usual.date,
  };
  const result = def
    ? await guard(() =>
        (def.permission === "report:read_financial" ? runFinancialReport : runOperationalReport)({
          key: def.key,
          ...asked,
          propertyId: sp.property ?? null,
        }),
      )
    : null;
  const open = (key: string) =>
    `/reports?${new URLSearchParams({ key, days: String(days), ...(sp.property ? { property: sp.property } : {}) }).toString()}#result`;
  const name = (key: string) => (t.has(`catalogue.${key}.name`) ? t(`catalogue.${key}.name`) : key);
  const describe = (key: string) => t(`catalogue.${key}.description`);

  const k = o.kpis;
  const cur = k.currency;
  const fmt = (minor: number | null) => money(minor, cur, locale);
  const pct = (bps: number | null) =>
    percent(bps === null ? null : bps / 100, { ratio: false, locale });
  const prior = t("prior", { n: days });
  const deltaPts =
    k.current.occupancyBps !== null && k.previous.occupancyBps !== null
      ? Math.round((k.current.occupancyBps - k.previous.occupancyBps) / 100)
      : null;
  const deltaMoney = (a: number | null, b: number | null) =>
    a !== null && b !== null
      ? `${signed(a - b, money(Math.abs(a - b), cur, locale), locale)} ${prior}`
      : t("noPrior");
  const revenueChange =
    k.previous.roomRevenueMinor > 0
      ? Math.round(
          ((k.current.roomRevenueMinor - k.previous.roomRevenueMinor) * 100) /
            k.previous.roomRevenueMinor,
        )
      : null;
  const channels = k.channels.filter((c) => c.revenueMinor > 0);
  const commission = k.channels.reduce((a, c) => a + c.commissionMinor, 0);
  const label = (c: string) => channelLabel(c, t("direct"));
  const color = (c: string, i: number) => {
    const b = channelBucket(c);
    return b === "other" ? ["#94a3b8", "#c4ccc9", "#64748b"][i % 3]! : BUCKET_COLOR[b];
  };
  const maxWeek = Math.max(1, ...o.weeks.map((w) => w.occupancyBps ?? 0));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <OverviewFilters
          days={days}
          propertyId={sp.property ?? ""}
          periods={PERIODS.map((p) => ({ value: p, label: t("lastDays", { n: p }) }))}
          properties={v.properties}
          labels={{
            period: t("period"),
            property: t("property"),
            allProperties: t("allProperties"),
          }}
        />
        {v.mayExport ? (
          <AnchorButton
            href={`/api/v1/reports/kpi_summary.csv?${reportQuery({ ...o.window, date: v.today }, sp.property ?? null)}`}
            size="sm"
          >
            {t("exportCsvLong")}
          </AnchorButton>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="reports-kpis">
        <Stat
          label={t("metric.occupancy")}
          value={pct(k.current.occupancyBps)}
          hint={
            deltaPts === null
              ? t("noPrior")
              : t("ptsVsPrior", {
                  n: signed(deltaPts, String(Math.abs(deltaPts)), locale),
                  days,
                })
          }
        />
        <Stat
          label={t("metric.adr")}
          value={fmt(k.current.adrMinor)}
          hint={deltaMoney(k.current.adrMinor, k.previous.adrMinor)}
        />
        <Stat
          label={t("metric.revpar")}
          value={fmt(k.current.revparMinor)}
          hint={deltaMoney(k.current.revparMinor, k.previous.revparMinor)}
        />
        <Stat
          label={t("revenue")}
          value={fmt(k.current.roomRevenueMinor)}
          hint={
            revenueChange === null
              ? t("roomsSold", { n: k.current.roomsSold })
              : t("pctVsPrior", {
                  change: signed(
                    revenueChange,
                    percent(Math.abs(revenueChange), { ratio: false, locale }),
                    locale,
                  ),
                  days,
                })
          }
        />
        <Stat
          label={t("leadTime")}
          value={k.leadTimeMedianDays === null ? "—" : t("daysN", { n: k.leadTimeMedianDays })}
          hint={t("leadTimeHint")}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)]">
        <Card title={t("occupancyByWeek")}>
          {o.weeks.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">{t("noRollups")}</p>
          ) : (
            <Columns
              testId="occupancy-by-week"
              columns={o.weeks.map((w) => ({
                label: t("weekShort", { n: w.week }),
                caption: pct(w.occupancyBps),
                value: w.occupancyBps ?? 0,
                max: maxWeek,
              }))}
            />
          )}
        </Card>
        <Card title={t("revenueByChannel")}>
          {channels.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">{t("noRevenue")}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-6" data-testid="revenue-by-channel">
              <Donut
                segments={channels.map((c, i) => ({
                  shareBps: c.revenueShareBps ?? 0,
                  color: color(c.channel, i),
                }))}
              />
              <ul className="flex min-w-[180px] flex-1 flex-col gap-2.5 text-sm">
                {channels.map((c, i) => (
                  <li key={c.channel} className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2">
                      <span
                        className="size-2 rounded-full"
                        style={{ background: color(c.channel, i) }}
                      />
                      {label(c.channel)}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {pct(c.revenueShareBps)} · {fmt(c.revenueMinor)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {commission > 0 ? (
            <p className="mt-3 text-xs text-muted">
              {t("commissionPaid", { amount: fmt(commission) })}
            </p>
          ) : null}
        </Card>
      </div>

      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="report-cards">
        {FEATURED.map((key) => {
          const r = v.catalogue.find((x) => x.key === key);
          if (!r) return null;
          return (
            <li key={key}>
              <Link
                href={open(key)}
                className="flex h-full flex-col gap-1 rounded-card border border-border bg-surface px-4.5 py-4 transition-colors hover:border-accent"
                data-testid={`report-${key}`}
              >
                <strong className="text-[15px] font-bold text-foreground">{name(key)}</strong>
                <span className="text-[13px] text-muted">{describe(key)}</span>
              </Link>
            </li>
          );
        })}
        {v.mayExportAll ? (
          <li>
            <Link
              href="/settings/billing"
              className="flex h-full flex-col gap-1 rounded-card border border-border bg-surface px-4.5 py-4 transition-colors hover:border-accent"
            >
              <strong className="text-[15px] font-bold text-foreground">
                {t("exportEverything")}
              </strong>
              <span className="text-[13px] text-muted">{t("exportEverythingHint")}</span>
            </Link>
          </li>
        ) : null}
      </ul>
      <details className="-mt-2">
        <summary className="cursor-pointer text-sm text-muted select-none hover:text-foreground">
          {t("allReports", { n: v.catalogue.length })}
        </summary>
        <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {v.catalogue.map((r) => (
            <li key={r.key}>
              <Link
                href={open(r.key)}
                className="text-accent hover:underline"
                title={describe(r.key)}
              >
                {name(r.key)}
              </Link>
              <span className="text-muted"> · {t(`groups.${r.group}`)}</span>
            </li>
          ))}
        </ul>
      </details>

      {def && result ? (
        <ReportView
          def={def}
          result={result}
          asked={asked}
          propertyId={sp.property ?? null}
          properties={v.properties}
          mayExport={v.mayExport}
        />
      ) : null}

      <MonthOverview propertyId={sp.property ?? null} mayExport={v.mayExport} />

      {v.mayExport || v.mayBudget ? (
        <div className="grid gap-5 lg:grid-cols-2">
          {v.mayExport ? (
            <Card title={t("schedules")}>
              {v.schedules.length === 0 ? (
                <EmptyState
                  title={t("noSchedules")}
                  description={t("noSchedulesHint")}
                  action={
                    <LinkButton href={open("kpi_summary")} size="sm">
                      {t("runFirst")}
                    </LinkButton>
                  }
                />
              ) : (
                <DataTable
                  columns={[
                    t("report"),
                    t("cadenceLabel"),
                    t("format"),
                    t("lastSent"),
                    {
                      label: <span className="sr-only">{t("actions")}</span>,
                      align: "end",
                      card: "aside",
                    },
                  ]}
                  rows={v.schedules.map((s) => [
                    <span key="n" data-testid="schedule-row">
                      <span className="font-medium text-foreground">{s.name}</span>
                      <span className="text-muted"> · {name(s.reportKey)}</span>
                      <span className="block text-xs text-muted">{s.recipients.join(", ")}</span>
                    </span>,
                    t.has(`cadence.${s.cadence}`) ? t(`cadence.${s.cadence}`) : s.cadence,
                    s.format.toUpperCase(),
                    s.lastSentAt ? dayMonth(dateThere(s.lastSentAt, v.zone), locale) : "—",
                    <form key="d" action={deleteScheduleAction}>
                      <input type="hidden" name="id" value={s.id} />
                      <SubmitButton variant="ghost" size="sm">
                        {t("remove")}
                      </SubmitButton>
                    </form>,
                  ])}
                  dense
                />
              )}
            </Card>
          ) : null}

          {v.mayBudget ? (
            <Card title={t("budgets")} description={t("budgetsLead")}>
              <form action={saveBudgetAction}>
                <FormRow>
                  <Select name="propertyId" label={t("property")} className="w-56">
                    {v.properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </Select>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="bmonth">{t("month")}</Label>
                    <Input id="bmonth" type="month" name="month" className="w-44" />
                  </div>
                  <Field
                    label={t("budgetRevenue")}
                    name="roomRevenue"
                    type="text"
                    inputMode="decimal"
                    className="w-44"
                  />
                  <Field
                    label={t("budgetOccupancy")}
                    name="occupancy"
                    type="number"
                    required={false}
                    className="w-44"
                  />
                  <SubmitButton variant="secondary">{t("saveBudget")}</SubmitButton>
                </FormRow>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
