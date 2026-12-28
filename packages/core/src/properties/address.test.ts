import { describe, expect, it } from "vitest";
import { addressLine } from "./address.js";

describe("addressLine", () => {
  it("puts street, postcode and town on one line", () => {
    expect(addressLine({ street: "Rua do Duque 21", postcode: "1200-159", city: "Lisbon" })).toBe(
      "Rua do Duque 21, 1200-159 Lisbon",
    );
    expect(addressLine({ street: " Rua do Duque 21 ", city: "Lisbon" })).toBe(
      "Rua do Duque 21, Lisbon",
    );
    expect(addressLine({ street: "Rua do Duque 21", country: "PT" })).toBe("Rua do Duque 21");
  });

  it("says nothing without a street", () => {
    expect(addressLine({ city: "Lisbon" })).toBeNull();
    expect(addressLine({ street: "  ", city: "Lisbon" })).toBeNull();
    expect(addressLine({})).toBeNull();
    expect(addressLine(null)).toBeNull();
  });
});
