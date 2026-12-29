import { getLocale, getTranslations } from "next-intl/server";

/** The card processor as people know it; `written` is the language of a text for somebody else. */
export async function processorName(kind: string, written?: string): Promise<string> {
  if (kind === "stripe") return "Stripe";
  if (kind === "whop") return "Whop";
  const locale = written ?? (await getLocale());
  return (await getTranslations({ locale, namespace: "paymentPlans.itself" }))("test");
}
