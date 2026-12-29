import { freeUntil, type CancellationPolicy } from "@pms/core";
import { dayMonth, percent } from "./format";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** What cancelling costs, in one line for the host. `t` reads the texts under `cancelTerms`. */
export function cancelTerms(policy: CancellationPolicy, t: Say, locale: string): string {
  if (policy.type !== "flexible") return t(policy.type);
  return t("flexible", {
    days: policy.freeUntilDaysBefore,
    share: percent(policy.lateFeePercent, { ratio: false, locale }),
  });
}

/**
 * What cancelling costs, for a guest who is about to book: in short beside the price, and in full
 * where they accept it. Whoever books after the last free day reads what they would lose, never a
 * day that has passed. `t` reads the texts under `book`.
 */
export function guestTerms(
  policy: CancellationPolicy,
  stay: { arrival: string | null; today: string },
  t: Say,
  locale: string,
): { short: string; full: string } {
  const same = (text: string) => ({ short: text, full: text });
  if (policy.type === "non_refundable") return same(t("termsNonRefundable"));
  if (policy.type === "first_night") return same(t("termsFirstNight"));
  if (!stay.arrival) return same(t("termsFreeDays", { days: policy.freeUntilDaysBefore }));
  const last = freeUntil(policy, stay.arrival)!;
  const fee =
    policy.lateFeePercent >= 100
      ? t("feeAll")
      : t("feePercent", { percent: policy.lateFeePercent });
  if (last < stay.today) return same(t("termsLate", { fee }));
  const date = dayMonth(last, locale);
  return { short: t("termsFreeUntil", { date }), full: t("policyFlexible", { date, fee }) };
}
