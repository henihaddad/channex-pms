import { forbidden } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { READY_PLANS } from "@pms/core";
import { PageHeader } from "@/components/ui";
import { PlanEditor } from "../plan-editor";
import { editorView } from "../view";

export async function generateMetadata() {
  const t = await getTranslations("paymentPlans.editor");
  return { title: t("newTitle") };
}

/** A new payment plan, from a ready-made one or from "everything when they book" (spec 10 §10.4c). */
export default async function NewPlanPage({
  searchParams,
}: {
  searchParams: Promise<{ ready?: string }>;
}) {
  const { ready } = await searchParams;
  const [t, { mayEdit, view }] = await Promise.all([getTranslations("paymentPlans"), editorView()]);
  if (!mayEdit) forbidden();
  const key = (Object.keys(READY_PLANS) as Array<keyof typeof READY_PLANS>).find(
    (k) => k === ready,
  );
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("editor.newTitle")}
        crumb={[
          { href: "/financials/payment-plans", label: t("title") },
          { label: t("editor.newTitle") },
        ]}
        tabs={false}
      />
      <PlanEditor id={null} plan={key ? { parts: READY_PLANS[key] } : null} view={view} />
    </div>
  );
}
