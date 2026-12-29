import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseAmount } from "@pms/core";
import { priceFigure, priceInput, priceText } from "./calendar-price";

describe("priceInput", () => {
  it("is read back as the same amount, in every locale", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.constantFrom("en", "fr", "ar", "es", "pt"),
        fc.constantFrom("EUR", "USD", "JPY", "TND"),
        (minor, locale, currency) =>
          parseAmount(priceInput(minor, currency, locale), currency) === minor,
      ),
    );
  });
});

describe("price text", () => {
  it("writes the field value with the locale's mark and no trailing zeros", () => {
    expect(priceInput(12000, "EUR", "en")).toBe("120");
    expect(priceInput(12050, "EUR", "en")).toBe("120.50");
    expect(priceInput(12050, "EUR", "fr")).toBe("120,50");
    expect(priceInput(12000, "JPY", "fr")).toBe("12000");
    expect(priceInput(undefined, "EUR", "en")).toBe("");
  });

  it("copies the decimal amount with the currency's exponent", () => {
    expect(priceText(12050, "EUR")).toBe("120.50");
    expect(priceText(12000, "JPY")).toBe("12000");
  });

  it("shows the figure with the currency's decimals only when not whole", () => {
    expect(priceFigure(12000, "EUR", "en")).toBe("120");
    expect(priceFigure(124000, "EUR", "en")).toBe("1,240");
    expect(priceFigure(12050, "EUR", "en")).toBe("120.50");
    expect(priceFigure(12000, "JPY", "en")).toBe("12,000");
  });
});
