import { getLocale, getTranslations } from "next-intl/server";
import { USUAL_KEEP_MONTHS } from "@pms/core";
import { Alert, Card, ConfirmSubmit, SectionTitle, SubmitButton } from "@/components/ui";
import { memberships } from "@/server/auth-flows";
import { guard } from "@/server/guard";
import { currentSession } from "@/server/session";
import { deleteSampleAction, openSampleAction } from "../../workspace.actions";
import { LOCALES } from "@/i18n/request";
import { GuestDataForm, type Keeping } from "./guest-data";
import { loadOrganization, loadRetention } from "./organization.actions";
import { OrganizationForm } from "./organization-form";
import { codeName, languageItself } from "@/lib/iso";

export async function generateMetadata() {
  const t = await getTranslations("org");
  return { title: t("title") };
}

/** Organization (spec 13 §13.8): its name and the language new members and emails start in. */
export default async function OrganizationPage() {
  const [t, tb, locale] = [
    await getTranslations("org"),
    await getTranslations("billing"),
    await getLocale(),
  ];
  const org = await guard(() => loadOrganization());
  const languages = LOCALES.map((code) => ({ code, name: languageItself(code) }));
  const session = await currentSession();
  const sample = session ? (await memberships(session.userId)).find((o) => o.sample) : undefined;
  return (
    <div className="space-y-6">
      <SectionTitle>{t("title")}</SectionTitle>
      <Card>
        <OrganizationForm
          org={org}
          languages={languages}
          labels={{
            name: t("name"),
            locale: t("locale"),
            localeHint: t("localeHint"),
            save: t("save"),
            saving: t("saving"),
            saved: t("saved"),
          }}
        />
        <p className="mt-4 text-xs text-muted">
          /{org.slug} · {codeName("region", org.country, locale)} · {org.defaultCurrency} ·{" "}
          {tb(`states.${org.state}`)}
        </p>
      </Card>
      <GuestData />
      <Card title={t("sample.title")} data-testid="sample-settings">
        <p className="max-w-prose text-sm leading-relaxed text-muted">{t("sample.body")}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <form action={openSampleAction}>
            <SubmitButton
              variant="secondary"
              pendingLabel={sample ? undefined : t("sample.pending")}
              testId="sample-open"
            >
              {sample ? t("sample.open") : t("sample.create")}
            </SubmitButton>
          </form>
          {sample ? (
            <form action={deleteSampleAction}>
              <ConfirmSubmit
                size="md"
                title={t("sample.deleteTitle")}
                body={t("sample.deleteBody")}
                confirmLabel={t("sample.delete")}
                cancelLabel={t("sample.keep")}
              >
                {t("sample.delete")}
              </ConfirmSubmit>
            </form>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

/** How long guests are kept, and what changing it does (spec 13 §13.4; persona: `org_owner`, `org_admin`). */
async function GuestData() {
  const t = await getTranslations("guests.keep");
  const v = await guard(() => loadRetention());
  const label = (months: number) => t("months", { n: months });
  const named = (months: number) => {
    if (months === USUAL_KEEP_MONTHS) return t("usual", { months: label(months) });
    // nobody counts ten years in months
    return months > 24
      ? t("about", { months: label(months), years: Math.floor(months / 12) })
      : label(months);
  };
  const now = v.kept === null ? "" : String(v.kept);
  const choices: Keeping[] = [
    ...v.choices.map(({ months, due, kept }) => ({
      value: String(months),
      label: named(months),
      effect: [t("tonight", { n: due }), kept > 0 && t("held", { n: kept })]
        .filter(Boolean)
        .join(" "),
      sure: {
        title: t(due > 0 ? "sureTitle" : "sureNobody", { n: due, months: label(months) }),
        body: t(due > 0 ? "sureBody" : "sureLater", { months: label(months) }),
      },
    })),
    {
      value: "never",
      label: t("never"),
      effect: t("neverEffect"),
      sure: { title: t("neverSure"), body: t("neverBody") },
    },
  ];
  return (
    <Card title={t("title")} description={t("lead")} data-testid="guest-retention">
      <div className="flex flex-col gap-4">
        {now ? null : (
          <Alert tone="warning" live={false} data-testid="keep-undecided">
            {t("undecided")}
          </Alert>
        )}
        {v.can.change ? (
          <GuestDataForm
            now={now}
            usual={String(USUAL_KEEP_MONTHS)}
            choices={choices}
            words={{
              label: t("label"),
              save: t("save"),
              saving: t("saving"),
              keep: t("cancel"),
            }}
          />
        ) : (
          <p className="text-sm text-muted">
            {now ? t("now", { kept: choices.find((c) => c.value === now)!.label }) : null}{" "}
            {t("whoChanges")}
          </p>
        )}
      </div>
    </Card>
  );
}
