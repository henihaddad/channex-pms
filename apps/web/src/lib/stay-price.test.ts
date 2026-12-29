import { describe, expect, it } from "vitest";
import { channelLine, namedAmounts } from "./stay-price";

describe("the lines of a channel's bill", () => {
  it("writes the names of machines as people would", () => {
    expect(channelLine("CLEANING_FEE")).toBe("Cleaning fee");
    expect(channelLine("CITY_TAX (Withheld Tax) (7.20%)")).toBe("City tax (Withheld Tax) (7.20%)");
    for (const name of ["Breakfast", "VAT (5%)", "TVA", "Taxe de séjour", ""])
      expect(channelLine(name)).toBe(name);
  });

  it("names what is in the price with its amount, and by name only where it has none", () => {
    const lines = [
      { name: "Breakfast", amountMinor: 0 },
      { name: "VAT (5%)", amountMinor: 729 },
      { name: "CITY_TAX", amountMinor: 400 },
    ];
    expect(namedAmounts(lines, "EUR", "en")).toBe("Breakfast, VAT (5%) €7.29 and City tax €4.00");
    expect(namedAmounts(lines.slice(1, 2), "TND", "fr")).toMatch(/^VAT \(5%\) 0,729\sTND$/);
  });
});
