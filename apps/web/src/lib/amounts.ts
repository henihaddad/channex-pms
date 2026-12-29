/**
 * Amounts as hosts type them, converted to what is stored: money in the currency to integer minor
 * units (read by `parseAmount` in core), percentages ("20", "7.5 %") to integer basis points. Exact
 * string arithmetic, never floats (CLAUDE.md rule 4). Pure, so the server action and the form that
 * shows the stored value back share it.
 */

import { latinDigits, Money, parseAmount } from "@pms/core";

/** "12.50" EUR → 1250; "" → null; "abc", "1.5" JPY (too many decimals), negatives → undefined. */
export function decimalToMinor(raw: string, currency: string): number | null | undefined {
  return raw.trim() === "" ? null : (parseAmount(raw, currency.toUpperCase()) ?? undefined);
}

/** 1250 EUR → "12.50", 1200 → "12", 500 JPY → "500": what a host would type back in. */
export function minorToDecimal(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return "";
  const text = Money.of(minor, currency.toUpperCase()).toDecimalString();
  return text.replace(/\.0+$/, "");
}

/** "20" → 2000, "7.5" → 750, "7,25 %", "٧٫٢٥" → 725; "" → null; more than 2 decimals or negative → undefined. */
export function percentToBps(raw: string): number | null | undefined {
  const s = latinDigits(raw).replace(/[\s%٪]/g, "");
  if (s === "") return null;
  const m = /^(\d+)(?:[.,٫](\d{1,2}))?$/.exec(s);
  if (!m) return undefined;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** 2000 → "20", 750 → "7.5", 725 → "7.25". */
export function bpsToPercent(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "";
  const whole = Math.trunc(bps / 100);
  const frac = String(Math.abs(bps % 100))
    .padStart(2, "0")
    .replace(/0+$/, "");
  return frac ? `${String(whole)}.${frac}` : String(whole);
}

/** One whole euro, dinar or yen, in minor units. */
export const oneUnit = (currency: string): number => 10 ** Money.exponent(currency.toUpperCase());

/** An average or an estimate, in whole units of its currency: with cents it would look exact. */
export const wholeUnits = (minor: number, currency: string): number => {
  const unit = oneUnit(currency);
  return Math.round(minor / unit) * unit;
};
