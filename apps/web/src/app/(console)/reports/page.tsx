import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import {
  isReportKey,
  periodText,
  REPORT_GROUPS,
  REPORTS,
  reportWords,
  type ReportTable,
} from "@pms/core";
import Link from "@/components/link";
import { QuerySelect } from "@/components/query-select";
import { Card, EmptyState, LinkButton, PageHeader, SubmitButton } from "@/components/ui";
import { moment } from "@/lib/format";
import { OVERVIEW_PERIODS, overviewHref, reportHref, type Said } from "@/lib/report-address";
import { guard } from "@/server/guard";
import { Charts } from "./charts";
import { Mails } from "./mails";
import { Numbers } from "./numbers";
import { PeriodFilter } from "./period-filter";
import { filled, ReportRows } from "./report-table";
import { loadOverview, recountAction, type OverviewPage } from "./reports.actions";

export async function generateMetadata() {
  const t = await getTranslations("reports");
  return { title: t("title") };
}

/** As many listings as fit beside each other at a glance; the report has them all. */
const LISTINGS = 8;

/** Until December 2026 every report was drawn on this page: links from then find it where it is now. */
function whereItIsNow({ key, ...said }: Said): string | null {
  if (!isReportKey(key)) return null;
  const words = new URLSearchParams(
    Object.entries(said).filter((w): w is [string, string] => Boolean(w[1])),
  ).toString();
  return words ? `/reports/${key}?${words}` : `/reports/${key}`;
}

/**
 * Reports (spec 11 §11.2, §11.3; personas: portfolio manager, revenue manager, bookkeeper): how it
 * goes, in the numbers a portfolio is steered by; what is booked ahead; the listings next to each
 * other; and every report one press away.
 */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Said> }) {
  const said = await searchParams;
  const now = whereItIsNow(said);
  if (now) redirect(now);
  const [t, locale, page] = await Promise.all([
    getTranslations("reports"),
    getLocale(),
    guard(() => loadOverview(said)),
  ]);
  const { address: a, language, listings, place } = page;
  const { kpis } = page.numbers;
  const say = reportWords(language);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} titleOnPhone={false} />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <PeriodFilter
          preset={a.preset}
          period={a.period}
          offered={OVERVIEW_PERIODS}
          to={(preset) => overviewHref({ ...a, preset })}
          path="/reports"
          keep={{ property: a.propertyId, currency: a.currency }}
          language={language}
        />
        {listings.length > 1 ? (
          <QuerySelect
            name="property"
            label={t("property")}
            value={a.propertyId ?? ""}
            options={[
              { value: "", label: say.allProperties },
              ...listings.map((l) => ({ value: l.id, label: l.title })),
            ]}
            className="min-w-0 flex-1 sm:w-56 sm:flex-none"
          />
        ) : null}
        {kpis.currencies.length > 1 ? (
          <QuerySelect
            name="currency"
            label={t("currency")}
            value={kpis.currency}
            options={kpis.currencies.map((c) => ({ value: c, label: c }))}
            className="w-24"
          />
        ) : null}
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted lg:ms-auto lg:w-auto">
          <span role="status" data-testid="freshness">
            {kpis.freshness
              ? t("countedAt", { at: moment(kpis.freshness, place.timezone, locale) })
              : t("notCounted")}
          </span>
          <form action={recountAction}>
            <SubmitButton
              variant="ghost"
              size="sm"
              pendingLabel={t("counting")}
              testId="refresh-rollups"
            >
              {t("countAgain")}
            </SubmitButton>
          </form>
        </div>
      </div>
      <p className="-mt-2 text-sm font-semibold text-foreground">
        {periodText(a.period, language)}
      </p>
      <Numbers page={page} />
      <Charts page={page} />
      <Ahead page={page} />
      <Listings page={page} />
      <Catalogue page={page} />
      {page.mails ? (
        <Card title={t("mail.title")} data-testid="mails-card">
          {page.mails.length === 0 ? (
            <EmptyState title={t("mail.none")} description={t("mail.noneHint")} />
          ) : (
            <Mails mails={page.mails} />
          )}
        </Card>
      ) : null}
    </div>
  );
}

/** The next three months as they are booked now, and what the last week added. */
async function Ahead({ page }: { page: OverviewPage }) {
  const t = await getTranslations("reports");
  const { ahead, language, address } = page;
  if (ahead.rows.length === 0) return null;
  const { name, about } = reportWords(language).reports.pace_pickup;
  return (
    <Card
      title={name}
      description={about}
      actions={
        <LinkButton href={reportHref("pace_pickup", { propertyId: address.propertyId })} size="sm">
          {t("openReport")}
        </LinkButton>
      }
    >
      <ReportRows
        table={filled(ahead).table}
        language={language}
        name={name}
        framed={false}
        testId="booked-ahead"
      />
    </Card>
  );
}

/** The listings that earned most, against the same days of last year; the others are in the report. */
async function Listings({ page }: { page: OverviewPage }) {
  const t = await getTranslations("reports");
  const { language, address: a } = page;
  const { properties, kpis } = page.numbers;
  if (properties.length < 2) return null;
  const compared = properties.some((p) => p.changeBps !== null);
  const table: ReportTable = {
    key: "kpi_summary",
    columns: ["property", "occupancy", "adr", "revpar", "revenue", "change", "budget"],
    rows: properties.slice(0, LISTINGS).map((p) => ({
      cells: [
        p.title,
        p.kpis.occupancyBps,
        p.kpis.adrMinor,
        p.kpis.revparMinor,
        p.kpis.roomRevenueMinor,
        p.changeBps,
        p.budgetMinor,
      ],
      currency: kpis.currency,
      about: { kind: "property", id: p.id },
    })),
    totals: [],
    facts: [],
  };
  const all = { preset: a.preset, period: a.period };
  return (
    <Card
      title={t("properties.title")}
      description={t(compared ? "properties.leadCompared" : "properties.lead")}
      actions={
        <>
          {compared ? (
            <LinkButton
              href={reportHref("kpi_summary", {
                ...all,
                sort: { column: "change", down: false },
              })}
              size="sm"
            >
              {t("properties.behind")}
            </LinkButton>
          ) : null}
          {page.mayPlan ? (
            <LinkButton href="/reports/budgets" size="sm">
              {t("budgets.title")}
            </LinkButton>
          ) : null}
          <LinkButton href={reportHref("kpi_summary", all)} size="sm" data-testid="all-properties">
            {t("properties.all", { n: properties.length })}
          </LinkButton>
        </>
      }
    >
      <ReportRows
        table={filled(table).table}
        language={language}
        name={t("properties.title")}
        framed={false}
        testId="league-table"
      />
    </Card>
  );
}

/** Every report this reader may open, by what it is about. */
async function Catalogue({ page }: { page: OverviewPage }) {
  const t = await getTranslations("reports");
  const say = reportWords(page.language);
  const groups = REPORT_GROUPS.map((group) => ({
    group,
    keys: page.reports.filter((key) => REPORTS[key].group === group),
  })).filter((g) => g.keys.length > 0);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="all-reports">
      <h2 id="all-reports" className="font-sans text-base font-bold text-foreground">
        {t("allReports", { n: page.reports.length })}
      </h2>
      <div className="grid items-start gap-5 lg:grid-cols-2" data-testid="report-cards">
        {groups.map(({ group, keys }) => (
          <Card key={group} title={say.groups[group]}>
            <ul className="-my-1 flex flex-col divide-y divide-border/70">
              {keys.map((key) => (
                <li key={key}>
                  <Link
                    href={reportHref(key, { propertyId: page.address.propertyId })}
                    className="group/report block py-2.5"
                    data-testid={`report-${key}`}
                  >
                    <span className="text-sm font-semibold text-foreground group-hover/report:underline">
                      {say.reports[key].name}
                    </span>
                    <span className="block text-[13px] leading-snug text-muted">
                      {say.reports[key].about}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </section>
  );
}
