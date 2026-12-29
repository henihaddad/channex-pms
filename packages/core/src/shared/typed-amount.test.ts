import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Money } from "./money.js";
import { latinDigits } from "./digits.js";
import { parseAmount } from "./typed-amount.js";

describe("latinDigits", () => {
  it("reads both rows of digits and leaves everything else alone", () => {
    expect(latinDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(latinDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(latinDigits("١٢٫٥ € 7")).toBe("12٫5 € 7");
  });
});

describe("parseAmount", () => {
  it("reads an amount in the currency's own decimals", () => {
    expect(parseAmount("45.5", "EUR")).toBe(4550);
    expect(parseAmount("45.5", "TND")).toBe(45500);
    expect(parseAmount("45,500", "TND")).toBe(45500);
    expect(parseAmount("12 000 ¥", "JPY")).toBe(12000);
    expect(parseAmount("1’200.50", "CHF")).toBe(120050);
    expect(parseAmount("٤٥٫٥٠٠", "TND")).toBe(45500);
  });
  it("reads three digits after a mark as thousands where the currency has fewer decimals", () => {
    expect(parseAmount("1.200", "EUR")).toBe(120000);
    expect(parseAmount("1,200", "JPY")).toBe(1200);
    expect(parseAmount("1.200", "TND")).toBe(1200);
  });
  it("answers null for everything that is not an amount", () => {
    for (const t of ["", " ", "abc", "-5", "12.3456", "1.2.3", "€", "12-13", "1,20,000"])
      expect(parseAmount(t, "EUR"), t).toBeNull();
    expect(parseAmount("120.5", "JPY")).toBeNull();
  });
  it("reads the figure out of the symbol or the code around it", () => {
    for (const t of ["€120.50", "EUR 120.50", "120,50 EUR", "≈ €120.50 ✓"])
      expect(parseAmount(t, "EUR"), t).toBe(12050);
    for (const t of ["12€50", "1 x 20", "€-5"]) expect(parseAmount(t, "EUR"), t).toBeNull();
  });
  it("leaves the marks of a currency's sign to the sign", () => {
    expect(parseAmount("Fr.50", "CHF")).toBe(5000);
    expect(parseAmount("Rs.500", "INR")).toBe(50000);
    expect(parseAmount("12,50 kr.", "SEK")).toBe(1250);
    expect(parseAmount("د.ت.\u200f ١٢٫٥٠٠", "TND")).toBe(12500);
    expect(parseAmount("120 د.ت.", "TND")).toBe(120000);
    expect(parseAmount("120,-", "EUR")).toBe(12000);
    for (const t of [".50", "€.50", "EUR ,50"]) expect(parseAmount(t, "EUR"), t).toBe(50);
  });
  it("does not take a letter for the digit it looks like, nor what is owed for what is had", () => {
    for (const t of ["8o", "8O EUR", "l20", "€ I5", "120-", "−5", "- 5"])
      expect(parseAmount(t, "EUR"), t).toBeNull();
  });
  it("is done at once with a text of any length", () => {
    const started = performance.now();
    expect(parseAmount("+".repeat(200_000) + "1" + "+".repeat(200_000) + "1", "EUR")).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
  it("reads back every amount it is given in the currency's decimals", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 ** 12 }),
        fc.constantFrom("EUR", "USD", "JPY", "TND", "KWD", "XOF"),
        (minor, currency) =>
          parseAmount(Money.of(minor, currency).toDecimalString(), currency) === minor,
      ),
    );
  });
});

describe("Money.fromUnits", () => {
  it("turns a channel's decimal number into minor units of the currency", () => {
    expect(Money.fromUnits(45.5, "EUR").minor).toBe(4550);
    expect(Money.fromUnits(45.5, "TND").minor).toBe(45500);
    expect(Money.fromUnits(12000, "JPY").minor).toBe(12000);
    expect(Money.fromUnits(-3.2, "EUR").minor).toBe(-320);
    // more decimals than the currency has: its smallest unit, never an error in a feed
    expect(Money.fromUnits(33.333333, "EUR").minor).toBe(3333);
    expect(() => Money.fromUnits(Number.NaN, "EUR")).toThrow();
  });
  it("is exact for every amount the currency can write", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 ** 10 }),
        fc.constantFrom("EUR", "JPY", "TND"),
        (minor, currency) => {
          const m = Money.of(minor, currency);
          return Money.fromUnits(Number(m.toDecimalString()), currency).minor === minor;
        },
      ),
    );
  });
});
