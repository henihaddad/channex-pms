import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { ruleEditor } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { RuleEditor } from "../rule-editor";

const load = withPermission(
  "yield_rule:update",
  { scope: "organization", audit: false },
  (ctx, ruleId: string) => ruleEditor(ctx, { ruleId }),
);

export async function generateMetadata() {
  const t = await getTranslations("priceRules.editor");
  return { title: t("editTitle") };
}

/** Change a price rule (spec 06 §6.5). */
export default async function EditRulePage({ params }: { params: Promise<{ ruleId: string }> }) {
  const { ruleId } = await params;
  const [t, view] = await Promise.all([getTranslations("priceRules"), guard(() => load(ruleId))]);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("editor.editTitle")}
        crumb={[{ href: "/calendar/rules", label: t("title") }, { label: view.rule!.name }]}
        tabs={false}
      />
      <RuleEditor
        rule={view.rule}
        start={null}
        others={view.others}
        listings={view.listings}
        preview={view.preview}
        today={view.today}
      />
    </div>
  );
}
