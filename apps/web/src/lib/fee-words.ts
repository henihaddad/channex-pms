import type { StayFee } from "@pms/core";
import { money } from "./format";
import type { PriceWords } from "./stay-price";

/**
 * A property's fee as a sentence says it: "€60 cleaning fee", "€15 a night for each guest above
 * 4", "€30 cleaning fee (stays of up to 3 nights)". The settings, the booking site and the staff
 * form all describe a fee with these words (`fees` strings).
 */
export function feeWords(f: StayFee, currency: string, t: PriceWords, locale: string): string {
  const what = t(`say.${f.kind}.${f.per}`, {
    price: money(f.amountMinor, currency, locale),
    name: f.name ?? "",
    count: f.includedGuests ?? 0,
  });
  const when =
    f.minNights !== null && f.maxNights !== null
      ? t("when.between", { min: f.minNights, max: f.maxNights })
      : f.minNights !== null
        ? t("when.from", { min: f.minNights })
        : f.maxNights !== null
          ? t("when.to", { max: f.maxNights })
          : null;
  return when ? t("withWhen", { what, when }) : what;
}
