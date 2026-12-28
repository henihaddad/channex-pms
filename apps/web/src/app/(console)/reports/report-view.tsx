import { getLocale, getTranslations } from "next-intl/server";
import type { ReportDefinition, ReportResult } from "@pms/jobs";
import {
  AnchorButton,
  Card,
  DataTable,
  DateInput,
  Field,
  FormRow,
  Select,
  SubmitButton,
} from "@/components/ui";
import { addDays } from "@/components/calendar-shared";
import { dayMonthYear } from "@/lib/format";
import { saveScheduleAction } from "./reports.actions";
import { shown } from "./words";

export interface Asked {
  from: string;
  /** The morning after the last day counted. */
  to: string;
  date: string;
}

/** The address of a report with what was asked of it; the files take the same. */
export const reportQuery = (asked: Asked, propertyId: string | null): string =>
  new URLSearchParams({ ...asked, ...(propertyId ? { property: propertyId } : {}) }).toString();

/**
 * One report (spec 11 §11.3): its days and place, the table in the reader's words, the same
 * figures as a file, and the mail that brings it every day, week or month.
 */
export async function ReportView({
  def,
  result,
  asked,
  propertyId,
  properties,
  mayExport,
}: {
  def: ReportDefinition;
  result: ReportResult;
  asked: Asked;
  propertyId: string | null;
  properties: Array<{ id: string; title: string }>;
  mayExport: boolean;
}) {
  const t = await getTranslations("reports");
  const locale = await getLocale();
  const table = shown(result, t, locale);
  const name = t(`catalogue.${def.key}.name`);
  const day = result.basisFacts.date;
  const basis = t(`basisOf.${def.key}`, {
    ...result.basisFacts,
    ...(day === undefined ? {} : { date: dayMonthYear(String(day), locale) }),
  });
  const file = `/api/v1/reports/${def.key}`;
  const qs = reportQuery(asked, propertyId);
  return (
    <div id="result" className="flex scroll-mt-24 flex-col gap-5">
      <Card title={name} description={basis} data-testid="report-result">
        <div className="flex flex-col gap-4">
          <form>
            <input type="hidden" name="key" value={def.key} />
            <FormRow>
              {def.over === "day" ? (
                <DateInput
                  name="date"
                  label={t("day")}
                  defaultValue={asked.date}
                  className="w-44"
                />
              ) : (
                <>
                  <DateInput
                    name="from"
                    label={t("from")}
                    defaultValue={asked.from}
                    className="w-44"
                  />
                  <DateInput
                    name="until"
                    label={t("until")}
                    defaultValue={addDays(asked.to, -1)}
                    className="w-44"
                  />
                </>
              )}
              <Select
                name="property"
                label={t("property")}
                defaultValue={propertyId ?? ""}
                className="w-56"
              >
                <option value="">{t("allProperties")}</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </Select>
              <SubmitButton testId="run-report">{t("run")}</SubmitButton>
              {mayExport ? (
                <>
                  <AnchorButton href={`${file}.csv?${qs}`} data-testid="export-csv">
                    {t("exportCsv")}
                  </AnchorButton>
                  <AnchorButton href={`${file}.pdf?${qs}`} data-testid="export-pdf">
                    {t("exportPdf")}
                  </AnchorButton>
                </>
              ) : null}
            </FormRow>
          </form>
          <DataTable
            columns={table.columns.map((c) => ({
              label: c.label,
              align: c.numeric ? "end" : "start",
            }))}
            rows={table.rows}
            empty={t("nothing")}
            dense
          />
        </div>
      </Card>
      {mayExport ? (
        <Card title={t("schedule")} description={t(`scheduleHint.${def.over ?? "past"}`)}>
          <form action={saveScheduleAction} data-testid="schedule-form">
            <input type="hidden" name="reportKey" value={def.key} />
            <input type="hidden" name="propertyId" value={propertyId ?? ""} />
            <FormRow>
              <Field label={t("scheduleName")} name="name" defaultValue={name} className="w-56" />
              <Field
                label={t("recipientsLabel")}
                name="recipients"
                placeholder={t("recipientsPlaceholder")}
                description={t("recipientsHint")}
                type="text"
                inputMode="email"
                spellCheck={false}
                className="w-80"
              />
              <Select
                name="cadence"
                label={t("cadenceLabel")}
                defaultValue={def.over === "day" ? "daily" : "weekly"}
                className="w-40"
                options={(["daily", "weekly", "monthly"] as const).map((c) => ({
                  value: c,
                  label: t(`cadence.${c}`),
                }))}
              />
              <Select
                name="format"
                label={t("format")}
                defaultValue="csv"
                className="w-28"
                options={[
                  { value: "csv", label: t("exportCsv") },
                  { value: "pdf", label: t("exportPdf") },
                ]}
              />
              <SubmitButton variant="secondary" testId="save-schedule">
                {t("schedule")}
              </SubmitButton>
            </FormRow>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
