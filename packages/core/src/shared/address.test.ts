import { describe, expect, it } from "vitest";
import { addressLine } from "./address.js";

describe("an address in one line", () => {
  // the order Postgres gives the stored parts back in: shortest key first
  const alfama = {
    city: "Lisbon",
    street: "Rua dos Remédios 41",
    country: "PT",
    postcode: "1100-442",
  };

  it("reads as on an envelope, whatever order it is stored in", () => {
    expect(addressLine(alfama, "en")).toBe("Rua dos Remédios 41, 1100-442 Lisbon, Portugal");
    expect(addressLine({ ...alfama, country: "DE" }, "fr")).toBe(
      "Rua dos Remédios 41, 1100-442 Lisbon, Allemagne",
    );
  });

  it("puts the town first where people do", () => {
    expect(
      addressLine(
        { city: "London", street: "10 Downing Street", country: "GB", postcode: "SW1A 2AA" },
        "en",
      ),
    ).toBe("10 Downing Street, London SW1A 2AA, United Kingdom");
  });

  it("keeps one script in the line, so that it can be read out and shown to a driver", () => {
    expect(addressLine(alfama, "ar")).toBe("Rua dos Remédios 41, 1100-442 Lisbon, Portugal");
    expect(addressLine({ street: "شارع الحمراء 12", city: "بيروت", country: "LB" }, "en")).toBe(
      "شارع الحمراء 12، بيروت، لبنان",
    );
  });

  it("says what there is, and nothing for nothing", () => {
    expect(addressLine({ city: "Porto", country: "PT", street: " " }, "en")).toBe(
      "Porto, Portugal",
    );
    expect(addressLine({ city: "Porto", country: "Portugal" }, "fr")).toBe("Porto, Portugal");
    expect(addressLine({ street: "Rua A 1", floor: "2º dto", city: "Porto" }, "pt")).toBe(
      "Rua A 1, 2º dto, Porto",
    );
    expect(addressLine({}, "en")).toBe("");
    expect(addressLine(null, "en")).toBe("");
  });
});
