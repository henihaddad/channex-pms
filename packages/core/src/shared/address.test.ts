import { describe, expect, it } from "vitest";
import { addressLine } from "./address.js";

describe("addressLine", () => {
  it("puts the street first and the code where the country writes it", () => {
    expect(
      addressLine({
        city: "Lagos",
        street: "Estrada da Falésia 21",
        country: "PT",
        postcode: "8600-006",
      }),
    ).toBe("Estrada da Falésia 21, 8600-006 Lagos");
    expect(
      addressLine({ city: "Leeds", street: "4 Park Row", country: "gb", postcode: "LS1 5HD" }),
    ).toBe("4 Park Row, Leeds LS1 5HD");
  });

  it("leaves out what is not there and keeps what an import added", () => {
    expect(addressLine({ city: "Sintra" })).toBe("Sintra");
    expect(addressLine({ city: "Porto", street: " ", line2: "2.º Esq.", postcode: null })).toBe(
      "2.º Esq., Porto",
    );
    expect(addressLine({})).toBe("");
    expect(addressLine(null)).toBe("");
  });
});
