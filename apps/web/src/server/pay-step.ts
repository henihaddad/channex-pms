import { getTranslations } from "next-intl/server";
import { cardRefusal } from "@pms/core";
import type { NotPaid } from "@pms/jobs";
import type { PayStep } from "@/lib/pay-step";

/** What a guest is told of a payment that is not through: never a processor's own code. */
export async function payStep(r: NotPaid, round: number): Promise<PayStep> {
  if (r.state === "waiting") return { round, waiting: true };
  if (r.state === "requires_action") return { round, requiresAction: r.nextAction };
  const t = await getTranslations("paying");
  return { round, declined: `${t(`refused.${cardRefusal(r.reason)}`)} ${t("nothingTaken")}` };
}
