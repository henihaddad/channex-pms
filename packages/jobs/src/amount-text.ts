import { Money } from "@pms/core";

/** An amount as a guest reads it in a mail: their language's order and the currency's own decimals. */
export function amountText(minor: number, currency: string, locale: string): string {
  const exact = Money.of(minor, currency).toDecimalString() as `${number}`;
  return new Intl.NumberFormat(locale === "en" ? "en-GB" : locale, {
    style: "currency",
    currency,
    minimumFractionDigits: Money.exponent(currency),
  }).format(exact);
}
