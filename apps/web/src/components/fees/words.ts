import type { PricingDiscounts, StayFee, TaxRules } from "@pms/core";
import { feeWords } from "@/lib/fee-words";
import { money, share } from "@/lib/format";
import type { PriceWords } from "@/lib/stay-price";
import type { Charges } from "./types";

/** How a place's fees, discounts and taxes read in one line each (`fees` and `feesPage` strings). */

export const feeList = (
  fees: readonly StayFee[],
  currency: string,
  t: PriceWords,
  locale: string,
): string[] => fees.map((f) => feeWords(f, currency, t, locale));

export function discountList(d: PricingDiscounts, t: PriceWords, locale: string): string[] {
  return [
    ...(d.weeklyBps ? [t("off.weekly", { percent: share(d.weeklyBps, locale) })] : []),
    ...(d.monthlyBps ? [t("off.monthly", { percent: share(d.monthlyBps, locale) })] : []),
    ...(d.earlyBirdBps
      ? [t("off.early", { percent: share(d.earlyBirdBps, locale), days: d.earlyBirdDays })]
      : []),
    ...(d.lastMinuteBps
      ? [t("off.late", { percent: share(d.lastMinuteBps, locale), days: d.lastMinuteDays })]
      : []),
  ];
}

export function taxList(
  taxes: TaxRules,
  currency: string,
  t: PriceWords,
  locale: string,
): string[] {
  const { vatBps, vatIncluded, cityTaxPerPersonNightMinor: city, cityTaxMaxNights: max } = taxes;
  const price = money(city, currency, locale);
  return [
    ...(vatBps > 0
      ? [
          t(vatIncluded === true ? "tax.vatIn" : "tax.vatOn", {
            percent: share(vatBps, locale),
          }),
        ]
      : []),
    ...(city > 0
      ? [max === null ? t("tax.city", { price }) : t("tax.cityMax", { price, nights: max })]
      : []),
  ];
}

/** Nothing on top of the nights and nothing off them. */
export const isPlain = (c: Pick<Charges, "fees" | "discounts">): boolean =>
  c.fees.length === 0 &&
  !c.discounts.weeklyBps &&
  !c.discounts.monthlyBps &&
  !c.discounts.earlyBirdBps &&
  !c.discounts.lastMinuteBps;
