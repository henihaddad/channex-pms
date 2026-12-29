import { forbidden, notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { PlanEditor } from "../plan-editor";
import { editorView } from "../view";

export async function generateMetadata() {
  const t = await getTranslations("paymentPlans.editor");
  return { title: t("editTitle") };
}

/** Change a payment plan (spec 10 §10.4c): new bookings follow it, guests who booked keep theirs. */
export default async function EditPlanPage({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  const [t, { plans, mayEdit, view }] = await Promise.all([
    getTranslations("paymentPlans"),
    editorView(),
  ]);
  if (!mayEdit) forbidden();
  const plan = plans.find((p) => p.id === planId);
  if (!plan) notFound();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("editor.editTitle")}
        crumb={[{ href: "/financials/payment-plans", label: t("title") }, { label: plan.name }]}
        tabs={false}
      />
      <PlanEditor id={plan.id} plan={plan} view={view} />
    </div>
  );
}
