import { getLocale, getTranslations } from "next-intl/server";
import { USUAL_KEEP_MONTHS } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { Alert, Card, Facts, SectionTitle } from "@/components/ui";
import { accountState } from "@/lib/account-state";
import { countryName, languageItself } from "@/lib/format";
import { guard } from "@/server/guard";
import { LOCALES } from "@/i18n/request";
import { GuestDataForm, type Keeping } from "./guest-data";
import { loadOrganization, loadRetention } from "./organization.actions";
import { OrganizationForm } from "./organization-form";

export async function generateMetadata() {
  const t = await getTranslations("org");
  return { title: t("title") };
}

/**
 * Organization (spec 13 §13.8): its name, the language new members and emails start in, and how long
 * guests are kept.
 */
export default async function OrganizationPage() {
  const t = await getTranslations("org");
  const ts = await getTranslations("org.states");
  const locale = await getLocale();
  const org = await guard(() => loadOrganization());
  const currencies = new Intl.DisplayNames([locale], { type: "currency" });
  const languages = LOCALES.map((code) => ({ code, name: languageItself(code) }));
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
        <Facts
          className="mt-5 border-t border-border pt-4"
          items={[
            [t("country"), countryName(org.country, locale)],
            [t("currency"), currencies.of(org.defaultCurrency) ?? org.defaultCurrency],
            [t("account"), accountState(org.state, ts)],
          ]}
        />
      </Card>
      <GuestData />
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
    <Card
      id="guest-data"
      className="scroll-mt-20"
      title={t("title")}
      description={t("lead")}
      data-testid="guest-retention"
    >
      <div className="flex flex-col gap-4">
        {now ? null : (
          <Alert tone="warning" live={false} data-testid="keep-undecided">
            {t("undecided")}
          </Alert>
        )}
        {v.can.change ? (
          <ClientMessages namespaces={["guests.keep", "perPlace"]}>
            <GuestDataForm now={now} usual={String(USUAL_KEEP_MONTHS)} choices={choices} />
          </ClientMessages>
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
