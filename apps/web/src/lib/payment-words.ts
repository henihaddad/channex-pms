import type { InstalmentTerms, PaymentPlan } from "@pms/core";
import { exactMoney, money } from "@/lib/format";

/**
 * A payment plan in words (spec 10 §10.4c): "30% when they book · the rest 30 days before arrival".
 * The same words in the list of plans, the editor, on a reservation and for a new booking.
 */

/** What both `getTranslations("paymentPlans")` and `useTranslations("paymentPlans")` can do. */
export type SayPlan = (key: string, values?: Record<string, string | number>) => string;

const percent = (bps: number, locale: string): string =>
  new Intl.NumberFormat(locale === "en" ? "en-GB" : locale, {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(bps / 10_000);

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
        ? percent(amount.percentBps, locale)
        : amount.kind === "fixed"
          ? money(amount.amountMinor, currency, locale)
          : say(alone ? "amount.all" : "amount.rest"),
    when: whenWords(part, say),
  });
}

/** The day a payment falls on, as far as an order needs one: booking first, then towards arrival. */
const place = (t: InstalmentTerms): number =>
  t.trigger === "confirmation"
    ? -Infinity
    : t.trigger === "before_arrival"
      ? -t.offsetDays
      : t.offsetDays;

/** The whole plan, its payments in the order guests meet them, then the deposit. */
export function planWords(
  plan: Pick<PaymentPlan, "parts" | "deposit">,
  say: SayPlan,
  currency: string,
  locale: string,
): string {
  const parts = [...plan.parts]
    .sort((a, b) => place(a) - place(b))
    .map((p) => partWords(p, plan.parts.length === 1, say, currency, locale));
  return [
    ...parts,
    ...(plan.deposit
      ? [say("deposit", { amount: exactMoney(plan.deposit.amountMinor, currency, locale) })]
      : []),
  ].join(" · ");
}
