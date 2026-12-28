import { Money } from "./money.js";

/** A locale Intl accepts, whatever a booking or a template carries; English reads day first here. */
export function writtenLocale(locale: string): string {
  if (/^en$/i.test(locale)) return "en-GB";
  try {
    return Intl.getCanonicalLocales(locale.replace(/_/g, "-"))[0] ?? "en-GB";
  } catch {
    return "en-GB";
  }
}

/** An amount as a guest reads it: their language's order and the currency's own decimals. */
export function amountText(minor: number, currency: string, locale: string): string {
  const exact = Money.of(minor, currency).toDecimalString() as `${number}`;
  return new Intl.NumberFormat(writtenLocale(locale), {
    style: "currency",
    currency,
    minimumFractionDigits: Money.exponent(currency),
  }).format(exact);
}
