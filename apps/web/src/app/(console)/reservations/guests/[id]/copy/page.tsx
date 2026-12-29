import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { NavSelect } from "@/components/nav-select";
import { PrintButton } from "@/components/print-button";
import { Alert, AnchorButton, PageHeader } from "@/components/ui";
import { LOCALES } from "@/i18n/request";
import { languageItself } from "@/lib/format";
import { guard } from "@/server/guard";
import { guestNames } from "@/server/guest-name";
import { loadGuestCopy } from "../../guests.actions";
import { Paper } from "./paper";

export async function generateMetadata() {
  const t = await getTranslations("guests");
  return { title: t("copy.crumb") };
}

/**
 * What a guest gets who asks what is kept about them (spec 08 GST-7, spec 13 §13.3; persona:
 * `property_manager`, `org_admin`): on paper in their language, and as a file for a program.
 */
export default async function CopyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, said, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("guests"),
    getLocale(),
  ]);
  const notes = said.notes !== "0";
  const language = LOCALES.find((l) => l === said.lang) ?? locale;
  const v = await guard(() => loadGuestCopy(id, { notes }));
  if (!v) redirect(`/reservations/guests/${id}`);
  const { named, called } = await guestNames();
  const page = `/reservations/guests/${v.person}`;
  const to = (over: { lang?: string; notes?: boolean }): string => {
    const query = new URLSearchParams();
    const lang = over.lang ?? language;
    if (lang !== locale) query.set("lang", lang);
    if (!(over.notes ?? notes)) query.set("notes", "0");
    return query.size > 0 ? `${page}/copy?${query}` : `${page}/copy`;
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-5 print:hidden">
        <PageHeader
          title={t("copy.title", { name: called(v.name) })}
          description={t("copy.lead")}
          crumb={[
            { href: "/reservations/guests", label: t("title") },
            { href: page, label: named(v.name) },
            { label: t("copy.crumb") },
          ]}
          tabs={false}
          actions={
            <>
              <AnchorButton
                href={`/api/v1/guests/${v.person}/copy${notes ? "" : "?notes=0"}`}
                data-testid="copy-file"
              >
                {t("copy.file")}
              </AnchorButton>
              <PrintButton>{t("copy.print")}</PrintButton>
            </>
          }
        />
        <div className="flex flex-wrap items-center gap-3">
          <NavSelect
            label={t("copy.notes")}
            value={notes ? "1" : "0"}
            options={[
              { value: "1", label: t("copy.withNotes"), href: to({ notes: true }) },
              { value: "0", label: t("copy.withoutNotes"), href: to({ notes: false }) },
            ]}
            className="w-52"
            testId="copy-notes"
          />
          <NavSelect
            label={t("copy.language")}
            value={language}
            options={LOCALES.map((l) => ({
              value: l,
              label: languageItself(l),
              href: to({ lang: l }),
            }))}
            className="w-40"
            testId="copy-language"
          />
        </div>
        <Alert tone="info" live={false}>
          {t(notes ? "copy.read" : "copy.leftOut")}
        </Alert>
      </div>
      <Paper view={v} locale={language} />
    </div>
  );
}
