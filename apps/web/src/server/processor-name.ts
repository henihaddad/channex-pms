import { getTranslations } from "next-intl/server";

/** The card processor as people know it. */
export async function processorName(kind: string): Promise<string> {
  if (kind === "stripe") return "Stripe";
  if (kind === "whop") return "Whop";
  return (await getTranslations("paymentPlans.itself"))("test");
}
