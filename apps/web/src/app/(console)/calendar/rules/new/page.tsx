import { getTranslations } from "next-intl/server";
import { RULE_TEMPLATES, ruleTemplate, type RuleTemplate } from "@pms/core";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { ruleEditor } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { RuleEditor } from "../rule-editor";

const load = withPermission(
  "yield_rule:create",
  { scope: "organization", audit: false },
  (ctx, propertyId: string | undefined) => ruleEditor(ctx, { propertyId }),
);

export async function generateMetadata() {
  const t = await getTranslations("priceRules.editor");
  return { title: t("newTitle") };
}

/** A new price rule, from nothing or from a ready-made one (spec 06 §6.5). */
export default async function NewRulePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  // `listing` is the one the rule is for (an opportunity's link), `propertyId` only the preview's
  const { template, propertyId, listing } = await searchParams;
  const [t, view] = await Promise.all([
    getTranslations("priceRules"),
    guard(() => load(listing ?? propertyId)),
  ]);
  const key = RULE_TEMPLATES.find((k): k is RuleTemplate => k === template);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("editor.newTitle")}
        crumb={[{ href: "/calendar/rules", label: t("title") }, { label: t("editor.newTitle") }]}
        tabs={false}
      />
      <RuleEditor
        rule={null}
        start={
          key
            ? {
                name: t(`templates.${key}.name`),
                ...ruleTemplate(key, view.today),
                propertyIds: view.listings.some((l) => l.id === listing) ? [listing!] : null,
              }
            : null
        }
        others={view.others}
        listings={view.listings}
        preview={view.preview}
        today={view.today}
      />
    </div>
  );
}
