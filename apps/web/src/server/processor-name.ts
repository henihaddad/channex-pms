import { getTranslations } from "next-intl/server";

/** The card processor as people know it, in the reader's language unless another is asked for. */
export async function processorName(kind: string, locale?: string): Promise<string> {
  const namespace = "paymentPlans.itself";
  const t = await (locale ? getTranslations({ locale, namespace }) : getTranslations(namespace));
  if (kind === "stripe") return "Stripe";
  if (kind === "whop") return "Whop";
  return t(kind === "sample" ? "sample" : "test");
}
