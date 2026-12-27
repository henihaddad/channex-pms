import { Money } from "@pms/core";

/**
 * Prices as a host reads them in the calendar and in its fields. What they type back is read by
 * `parseAmount` in core. Money stays integer minor units (CLAUDE.md rule 4), never a float.
 */

/** The decimal mark of a locale ("," in French, "." in English), "." when it is neither. */
export function decimalMark(locale: string): "," | "." {
  const part = new Intl.NumberFormat(locale)
    .formatToParts(1.5)
    .find((p) => p.type === "decimal")?.value;
  return part === "," ? "," : ".";
}

/** Minor units as an editable field value: "120" or "120,50" in the locale's mark, no symbol. */
export function priceInput(minor: number | undefined, currency: string, locale: string): string {
  if (minor === undefined) return "";
  const s = Money.of(minor, currency).toDecimalString();
  const [w, f] = s.split(".");
  if (!f || /^0+$/.test(f)) return w!;
  return `${w!}${decimalMark(locale)}${f}`;
}

/** Minor units as plain text for the clipboard: "120.50", with the currency's exponent. */
export const priceText = (minor: number, currency: string): string =>
  Money.of(minor, currency).toDecimalString();

/**
 * The figure a night's tile shows: the locale's digits and grouping, the currency's decimals
 * only when the amount is not whole ("120", "1,240", "120.50"), no symbol. The same arithmetic
 * as `money()` in lib/format, the one place minor units become text.
 */
export function priceFigure(minor: number, currency: string, locale: string): string {
  const exp = Money.exponent(currency);
  const unit = 10 ** exp;
  const whole = minor % unit === 0;
  return new Intl.NumberFormat(locale === "en" ? "en-GB" : locale, {
    minimumFractionDigits: whole ? 0 : exp,
    maximumFractionDigits: whole ? 0 : exp,
  }).format(minor / unit);
}
