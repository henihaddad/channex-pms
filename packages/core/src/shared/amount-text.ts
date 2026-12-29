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

/**
 * A sign stands in front of its figure. In an Arabic sentence that takes the two marks the locale's
 * own format writes: without them the sign lands behind the digits.
 */
export const withSign = (sign: "+" | "−", size: string, locale: string): string =>
  /^ar\b/i.test(locale) ? `\u200f\u200e${sign}${size.replace(/^\u200f/, "")}` : `${sign}${size}`;

/** An amount as a guest reads it: their language's order and the currency's own decimals. */
export function amountText(minor: number, currency: string, locale: string): string {
  const exact = Money.of(Math.abs(minor), currency).toDecimalString() as `${number}`;
  const size = new Intl.NumberFormat(writtenLocale(locale), {
    style: "currency",
    currency,
    minimumFractionDigits: Money.exponent(currency),
  }).format(exact);
  return minor < 0 ? withSign("−", size, locale) : size;
}
