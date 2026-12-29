import { getTranslations } from "next-intl/server";
import { cardRefusal, type RefundRefusal } from "@pms/core";
import type { AskOutcome, ChargeResult } from "@pms/jobs";
import { whyNotBack } from "@/lib/refund-words";

const words = (locale: string) => getTranslations({ locale, namespace: "reservations.pay" });

/** Why nothing was taken from the card a guest left, for whoever pressed the button; null when it was. */
export async function whyNotCharged(r: ChargeResult, locale: string): Promise<string | null> {
  const t = await words(locale);
  switch (r.state) {
    case "paid":
      return null;
    case "declined":
      return t("cardRefused", { reason: t(`refusal.${cardRefusal(r.reason)}`) });
    case "waiting":
      return t("chargeWaiting");
    case "no_card":
      return t("noCardKept");
    case "closed":
      return t("refusedTo.closed");
  }
}

/** Why money did not go back to a card, once more. */
export async function whyNotSent(why: RefundRefusal, locale: string): Promise<string> {
  const say = await getTranslations({ locale, namespace: "alertsPage.text.refund_refused" });
  return whyNotBack(say, why, false);
}

/** Why a guest was not written to about what they are asked for; null when they were. */
export async function whyNotAsked(r: AskOutcome, locale: string): Promise<string | null> {
  return r === "asked" ? null : (await words(locale))(`refusedTo.${r}`);
}
