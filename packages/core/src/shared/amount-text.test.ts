import { describe, expect, it } from "vitest";
import { amountText } from "./amount-text.js";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("an amount as text", () => {
  it("has the decimals of its currency and the marks of its reader", () => {
    expect(amountText(33_000, "EUR", "en")).toBe("€330.00");
    expect(plain(amountText(33_000, "eur", "fr"))).toBe("330,00 €");
    expect(plain(amountText(12_000, "JPY", "en"))).toBe("¥12,000");
    // a dollar of which country: the code says it
    expect(plain(amountText(33_000, "AUD", "en"))).toBe("AUD 330.00");
    expect(plain(amountText(33_000, "TND", "fr"))).toBe("33,000 TND");
  });

  it("has a real minus, and a plus where both are listed", () => {
    expect(amountText(-805, "EUR", "en")).toBe("−€8.05");
    expect(amountText(805, "EUR", "en", "exceptZero")).toBe("+€8.05");
    expect(amountText(0, "EUR", "en", "exceptZero")).toBe("€0.00");
  });
});
