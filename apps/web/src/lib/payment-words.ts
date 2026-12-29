import type { InstalmentTerms, PaymentPlan } from "@pms/core";
import { money, share } from "./format";

/**
 * A payment plan in words (spec 10 §10.4c): "30% when they book · the rest 30 days before arrival".
 * The same words in the list of plans, in the editor and beside an instalment of a reservation.
 */

/** What both `getTranslations("paymentPlans")` and `useTranslations("paymentPlans")` can do. */
export type SayPlan = (key: string, values?: Record<string, string | number>) => string;

/** "when they book", "30 days before arrival". */
export function whenWords(
  t: Pick<InstalmentTerms, "trigger" | "offsetDays">,
  say: SayPlan,
): string {
  if (t.trigger === "confirmation") return say("when.confirmation");
  if (t.offsetDays === 0) return say("when.arrival");
  return say(t.trigger === "before_arrival" ? "when.before" : "when.after", { n: t.offsetDays });
}

/** One payment: "30% when they book", "everything 14 days before arrival". */
export function partWords(
  part: InstalmentTerms,
  alone: boolean,
  say: SayPlan,
  currency: string,
  locale: string,
): string {
  const { amount } = part;
  return say("part", {
    amount:
      amount.kind === "percent"
        ? share(amount.percentBps, locale)
        : amount.kind === "fixed"
          ? money(amount.amountMinor, currency, locale)
          : say(alone ? "amount.all" : "amount.rest"),
    when: whenWords(part, say),
  });
}

/** Where a payment stands between booking and leaving, as far as an order needs one. */
const place = (t: InstalmentTerms): number => {
  if (t.trigger === "confirmation") return -Infinity;
  return t.trigger === "before_arrival" ? -t.offsetDays : t.offsetDays;
};

/** The whole plan, its payments in the order guests meet them. */
export const planWords = (
  plan: { parts: readonly InstalmentTerms[] } | Pick<PaymentPlan, "parts">,
  say: SayPlan,
  currency: string,
  locale: string,
): string =>
  [...plan.parts]
    .sort((a, b) => place(a) - place(b))
    .map((p) => partWords(p, plan.parts.length === 1, say, currency, locale))
    .join(" · ");
