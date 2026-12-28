import type { PaymentPlansView } from "@pms/jobs";
import { container } from "@/server/container";
import { guard } from "@/server/guard";
import { plansView } from "@/server/payment-plans";
import { processorName } from "@/server/processor-name";
import { withPermission } from "@/server/with-permission";
import type { EditorView } from "./plan-editor";

/** The plans, what they did and what cards can do here (spec 10 §10.4c). */
export const loadPlans = withPermission<[], PaymentPlansView>(
  "folio:read",
  { scope: "organization", audit: false },
  (ctx) => plansView(ctx),
);

/** What the editor needs, and the plans to find the one it opens. */
export async function editorView(): Promise<EditorView & Pick<PaymentPlansView, "plans">> {
  const { plans, properties, currency, processor, usual } = await guard(() => loadPlans());
  return {
    plans,
    properties,
    currency,
    processor,
    usual,
    processorName: await processorName(processor.kind),
    today: (await container()).clock.today("UTC").toString(),
  };
}
