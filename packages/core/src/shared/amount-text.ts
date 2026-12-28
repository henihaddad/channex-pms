import { Money } from "./money.js";

/** English reads day-first and in pounds-and-pence style, as the design writes it ("Fri 14 Nov"). */
export const textLocale = (locale: string): string => (locale === "en" ? "en-GB" : locale);

/** Currencies whose short symbol is unambiguous to hosts; the rest show their ISO code. */
const SYMBOLIC = new Set(["EUR", "USD", "GBP", "JPY", "INR"]);

/** The locale's currency format with a real minus, the sign where that language writes it. */
export function currencyText(
  value: number,
  currency: string,
  locale: string,
  options: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(textLocale(locale), {
    style: "currency",
    currency,
    currencyDisplay: SYMBOLIC.has(currency) ? "narrowSymbol" : "code",
    ...options,
  })
    .format(value)
    .replace("-", "−");
}

/**
 * An amount to the minor unit ("€330.00", "330,00 €", "¥12,000"), as a receipt reads: the locale's
 * currency format with every decimal the currency has (ISO 4217 exponent).
 */
export function amountText(
  minor: number,
  currency: string,
  locale: string,
  signDisplay: "auto" | "exceptZero" = "auto",
): string {
  const code = currency.toUpperCase();
  const exponent = Money.exponent(code);
  return currencyText(minor / 10 ** exponent, code, locale, {
    signDisplay,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
}
