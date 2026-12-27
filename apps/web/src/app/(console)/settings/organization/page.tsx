import { getLocale, getTranslations } from "next-intl/server";
import { Card, ConfirmSubmit, SectionTitle, SubmitButton } from "@/components/ui";
import { memberships } from "@/server/auth-flows";
import { guard } from "@/server/guard";
import { currentSession } from "@/server/session";
import { deleteSampleAction, openSampleAction } from "../../workspace.actions";
import { LOCALES } from "@/i18n/request";
import { loadOrganization } from "./organization.actions";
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
