import type { PaymentPlansView } from "@pms/jobs";
import { guard } from "@/server/guard";
import { plansView } from "@/server/payment-plans";
import { portfolioToday } from "@/server/portfolio-day";
import { processorName } from "@/server/processor-name";
import { withPermission } from "@/server/with-permission";
import type { EditorView } from "./plan-editor";

export interface PlansPage extends PaymentPlansView {
  /** The day where most of the listings are: the example stay is booked on it. */
  today: string;
  /** Whether whoever looks may change them: reading them takes less. */
  mayEdit: boolean;
}

/** The plans, what they did and what cards can do here (spec 10 §10.4c). */
export const loadPlans = withPermission<[], PlansPage>(
  "folio:read",
  { scope: "organization", audit: false },
  async (ctx) => ({
    ...(await plansView(ctx)),
    today: await portfolioToday(ctx),
    mayEdit: ctx.can("payment:capture"),
  }),
);

/** What the editor needs, and the plans to find the one it opens. */
export async function editorView(): Promise<
  Pick<PlansPage, "plans" | "mayEdit"> & { view: EditorView }
> {
  const { plans, mayEdit, properties, currency, processor, usual, today, reminders, howToPay } =
    await guard(() => loadPlans());
  const online = processor.kind !== "unconfigured";
  const way = online ? "link" : howToPay ? "words" : null;
  return {
    plans,
    mayEdit,
    view: {
      properties,
      currency,
      processor,
      usual,
      today,
      processorName: await processorName(processor.kind),
      asks: reminders ? way : null,
      wordsMissing: way === null,
    },
  };
}
