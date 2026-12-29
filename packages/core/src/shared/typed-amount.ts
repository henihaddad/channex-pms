import { latinDigits } from "./digits.js";
import { Money } from "./money.js";

const isDigit = (c: string): boolean => c >= "0" && c <= "9";

/**
 * From the first digit to the last, with the decimal mark that may begin them (".50"). A currency's
 * sign or code may stand around them, never inside, and a mark in it is its own: "Fr.50" is fifty.
 * Null for an amount below nothing, and where a letter was typed for a digit ("8o").
 */
function figuresIn(text: string): string | null {
  const all = [...text];
  const first = all.findIndex(isDigit);
  if (first < 0) return null;
  const last = all.findLastIndex(isDigit) + 1;
  const before = all.slice(0, first).join("");
  const after = all.slice(last).join("");
  if (/[-−]/.test(before) || /^\s*[-−]/.test(after)) return null;
  if (/(?<!\p{L})[OoIl]$/u.test(before) || /^[OoIl](?!\p{L})/u.test(after)) return null;
  const begins = /(?<!\p{L})[.,]$/u.test(before) ? before.slice(-1) : "";
  return begins + all.slice(first, last).join("");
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
  const t = figuresIn(latinDigits(text).replaceAll("٫", ".").replaceAll("٬", ","))?.replace(
    /[\s'’]/g,
    "",
  );
  if (!t || /[^\d.,]/.test(t)) return null;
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
