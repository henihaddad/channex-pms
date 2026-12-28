import { Money } from "./money.js";

/** Digits as an Arabic or a Persian keyboard types them, as the figures a number is read from. */
export const latinDigits = (text: string): string =>
  // both rows of digits start at a multiple of sixteen (U+0660, U+06F0)
  text.replace(/[٠-٩۰-۹]/g, (d) => String(d.codePointAt(0)! % 16));

/** From the first figure to the last: a currency symbol or code may stand around them, never inside. */
function figuresIn(text: string): string {
  const isFigure = (c: string): boolean => /[\d.,-]/.test(c);
  const all = [...text];
  const first = all.findIndex(isFigure);
  return first < 0 ? "" : all.slice(first, all.findLastIndex(isFigure) + 1).join("");
}

/**
 * An amount of money as a person types it, in minor units of the currency; null when the text is
 * not an amount of 0 or more with at most the currency's decimals. "120", "120.50", "120,50",
 * "1 200,50", "1,200.50", "€ 120", "١٢٠٫٥٠". Either mark may be the decimal one: the last "." or
 * "," followed by no more digits than the currency allows; a mark followed by exactly three digits
 * in a currency of fewer decimals groups thousands ("1.200" EUR is 1,200 euros, "1.250" TND is one
 * dinar and a quarter). Exact, never through a float (CLAUDE.md rule 4).
 *
 * The one reader of typed amounts: the calendar, every form and the imported files share it, so
 * the same text cannot mean two prices.
 */
export function parseAmount(text: string, currency: string): number | null {
  const exp = Money.exponent(currency);
  const t = figuresIn(
    latinDigits(text)
      .replaceAll("٫", ".")
      .replaceAll("٬", ",")
      .replace(/[\s'’]/g, ""),
  );
  if (t === "" || /[^\d.,]/.test(t)) return null;
  const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  let whole = t;
  let frac = "";
  if (last >= 0) {
    const after = t.slice(last + 1);
    const grouping = after.length === 3 && exp < 3 && /^\d{1,3}([.,]\d{3})*$/.test(t);
    if (!grouping) {
      whole = t.slice(0, last);
      frac = after;
    }
  }
  // marks left in the whole part group thousands, in threes ("1.200", "12,000,000")
  if (/[.,]/.test(whole) && !/^\d{1,3}([.,]\d{3})+$/.test(whole)) return null;
  whole = whole.replace(/[.,]/g, "");
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(frac) || (whole === "" && frac === "")) return null;
  if (frac.length > exp) return null;
  try {
    return Money.parse(frac ? `${whole || "0"}.${frac}` : whole, currency).minor;
  } catch {
    return null;
  }
}
