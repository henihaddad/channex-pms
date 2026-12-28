import type { StayEnding } from "@pms/core";
import { exactMoney } from "@/lib/format";
import type { EndingWords } from "./end-stay";

type T = (key: string, values?: Record<string, string | number>) => string;

/** What cancelling a stay and marking a no-show say alike; the dialog puts the amounts in as they are typed. */
export function endingWords(
  { t, currency, channel, locale }: { t: T; currency: string; channel: string; locale: string },
  ending: StayEnding | null,
  own: Pick<EndingWords, "title" | "effects" | "trigger" | "confirm" | "pending" | "done" | "fee">,
): EndingWords {
  return {
    ...own,
    keep: t("keepReservation"),
    policy: t("ending.policy", { amount: "{amount}" }),
    free: t("ending.free"),
    bad: t("errors.fee", { most: exactMoney(ending?.mostMinor ?? 0, currency, locale) }),
    toCard: t("ending.toCard", { amount: "{amount}" }),
    byHand: t("ending.byHand", { amount: "{amount}" }),
    open: t("ending.open", { amount: "{amount}" }),
    even: t("ending.even"),
    none: t("ending.ota", { channel }),
  };
}
