import { getLocale, getTranslations } from "next-intl/server";
import {
  accountLanguage,
  cellText,
  columnName,
  isReportKey,
  periodText,
  REPORT_FACTS,
  REPORTS,
  reportWords,
  USUAL_CADENCE,
  type ColumnKey,
} from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { NavSelect } from "@/components/nav-select";
import { PrintButton } from "@/components/print-button";
import {
  Alert,
  AnchorButton,
  Card,
  EmptyState,
  LinkButton,
  PageHeader,
  Stat,
} from "@/components/ui";
import { listed } from "@/lib/format";
import { nextSort, reportFileHref, reportHref, type Said } from "@/lib/report-address";
import { guard } from "@/server/guard";
import { PeriodFilter, PlaceFilter } from "../filters";
import { MAIL_WORDS } from "../mail-words";
import { ByMail } from "../mails";
import { filled, ReportRows } from "../report-table";
import { loadReport, type ReportPage } from "../reports.actions";

/** As many rows as somebody reads through; the files hold every one of them. */
const FIRST_ROWS = 200;
const MOST_ROWS = 2000;

interface Asked {
  params: Promise<{ key: string }>;
  searchParams: Promise<Said>;
}

export async function generateMetadata({ params }: Asked) {
  const [{ key }, t, locale] = await Promise.all([params, getTranslations("reports"), getLocale()]);
  const { reports } = reportWords(accountLanguage(locale));
  return { title: isReportKey(key) ? reports[key].name : t("title") };
}

/**
 * One report (spec 11 §11.3; personas: portfolio manager, bookkeeper, revenue manager, front desk):
 * its days and its listing on top, what it says as a table, the same as a file or by mail, and how
 * it is counted.
 */
export default async function OneReportPage({ params, searchParams }: Asked) {
  const [{ key }, said, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("reports"),
    getLocale(),
  ]);
  const r = await guard(() => loadReport(key, said));
  const { address: a, table, language, place } = r;
  const say = reportWords(language);
  const text = say.reports[r.key];
  const { table: drawn, empty } = filled(table);
  const shown = drawn.rows.slice(0, a.all ? MOST_ROWS : FIRST_ROWS);
  const to = (change: Partial<typeof a>): string => reportHref(r.key, { ...a, ...change });
  return (
    <div className="report-sheet flex flex-col gap-5">
      <PageHeader
        tabs={false}
        crumb={[{ href: "/reports", label: t("title") }, { label: text.name }]}
        title={text.name}
        description={text.about}
        actions={r.out ? <Out report={r} /> : null}
      />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <PeriodFilter
          preset={a.preset}
          period={a.period}
          offered={REPORTS[r.key].periods}
          to={(preset) => to({ preset })}
          path={`/reports/${r.key}`}
          keep={{ property: a.propertyId, sort: said.sort }}
          language={language}
        />
        <PlaceFilter listings={r.listings} place={place} language={language} />
      </div>
      <p className="text-sm text-foreground" data-testid="report-period-text">
        <Dotted
          parts={[
            <strong key="period" className="font-semibold">
              {periodText(a.period, language)}
            </strong>,
            place.property?.title ?? say.allProperties,
            <span key="rows" className="text-muted">
              {t("rowCount", { n: table.rows.length })}
            </span>,
          ]}
        />
      </p>
      {r.namesHidden ? (
        <Alert tone="info" live={false}>
          {t("namesHidden")}
        </Alert>
      ) : null}
      {table.facts.length > 0 && table.rows.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="report-facts">
          {table.facts.map((f) => (
            <Stat
              key={f.key}
              label={say.facts[f.key]}
              value={cellText(REPORT_FACTS[f.key], f.value, null, language) || "—"}
            />
          ))}
        </div>
      ) : null}
      {table.rows.length === 0 ? (
        <Card data-testid="report-result">
          <EmptyState title={t("nothing")} description={t("nothingHint")} />
        </Card>
      ) : (
        <>
          <PhoneOrder report={r} columns={drawn.columns} to={to} />
          <ReportRows
            table={{ ...drawn, rows: shown }}
            language={language}
            name={text.name}
            order={{ now: a.sort, to: (sort) => to({ sort }) }}
            propertyId={a.propertyId}
            wide={a.wide}
            testId="report-result"
          />
        </>
      )}
      {empty.length > 0 && table.rows.length > 0 ? (
        <p className="text-sm text-muted">
          {t("emptyColumns", {
            columns: listed(
              empty.map((c) => columnName(c, language)),
              locale,
            ),
          })}
        </p>
      ) : null}
      {shown.length < table.rows.length ? (
        <p className="text-sm text-muted" data-testid="list-footer">
          {t("firstRows", { shown: shown.length, total: table.rows.length })}{" "}
          {table.rows.length > MOST_ROWS && r.out ? t("fileHasAll") : null}{" "}
          {a.all ? null : (
            <Link
              href={to({ all: true })}
              scroll={false}
              className="font-semibold text-accent hover:underline"
            >
              {t("showAll")}
            </Link>
          )}
        </p>
      ) : null}
      <section className="max-w-[720px] break-inside-avoid text-sm text-muted">
        <h2 className="font-sans text-sm font-semibold text-foreground">{t("counted")}</h2>
        <p className="mt-1 leading-relaxed">{text.counted}</p>
      </section>
      {r.out ? (
        <Card
          id="email"
          title={t("mail.title")}
          description={t("mail.lead")}
          className="scroll-mt-20 print:hidden"
        >
          <ClientMessages namespaces={MAIL_WORDS}>
            <ByMail
              {...r.out}
              report={r.key}
              propertyId={a.propertyId}
              property={place.property?.title ?? null}
              usual={USUAL_CADENCE[REPORTS[r.key].group]}
            />
          </ClientMessages>
        </Card>
      ) : null}
    </div>
  );
}

/** What takes the report out of the console: files, paper, and the way to the mails. */
async function Out({ report }: { report: ReportPage }) {
  const t = await getTranslations("reports");
  const file = (format: "xlsx" | "csv") => reportFileHref(report.key, format, report.address);
  return (
    <>
      <AnchorButton href={file("xlsx")} data-testid="export-xlsx">
        {t("excel")}
      </AnchorButton>
      <AnchorButton href={file("csv")} data-testid="export-csv">
        {t("csv")}
      </AnchorButton>
      <PrintButton className="max-sm:hidden">{t("print")}</PrintButton>
      <LinkButton href="#email">{t("mail.open")}</LinkButton>
    </>
  );
}

/** On a phone there are no column heads to press: the order and the other columns are chosen here. */
async function PhoneOrder({
  report,
  columns: offered,
  to,
}: {
  report: ReportPage;
  /** Those that hold something. */
  columns: readonly ColumnKey[];
  to: (change: Partial<ReportPage["address"]>) => string;
}) {
  const t = await getTranslations("reports");
  const { address: a, language, key } = report;
  const { brief } = REPORTS[key];
  const columns = offered.filter((c) => a.wide || c === "currency" || brief.includes(c));
  return (
    <div className="flex flex-wrap items-center gap-2 sm:hidden print:hidden">
      <NavSelect
        label={t("sortBy")}
        value={a.sort?.column ?? ""}
        options={[
          { value: "", label: t("usualOrder"), href: to({ sort: null }) },
          ...columns.map((c) => ({
            value: c,
            label: t("sortedBy", { column: columnName(c, language) }),
            href: to({ sort: nextSort(c, null) }),
          })),
        ]}
        className="min-w-0 flex-1"
      />
      {a.sort ? (
        <LinkButton
          href={to({ sort: nextSort(a.sort.column, a.sort) })}
          scroll={false}
          size="sm"
          aria-label={t("turnRound")}
        >
          <span aria-hidden="true">{a.sort.down ? "↓" : "↑"}</span>
        </LinkButton>
      ) : null}
      {offered.length > columns.length || a.wide ? (
        <LinkButton href={to({ wide: !a.wide })} scroll={false} size="sm">
          {a.wide ? t("mainColumns") : t("allColumns")}
        </LinkButton>
      ) : null}
    </div>
  );
}
