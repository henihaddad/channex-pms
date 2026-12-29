import { describe, expect, it } from "vitest";
import { addressesIn } from "./mail-addresses";

describe("addresses somebody typed", () => {
  it("reads a list however it is written, each address once", () => {
    for (const text of [
      "ana@example.com, rui@example.pt",
      "ana@example.com;rui@example.pt",
      " ana@example.com\nrui@example.pt ana@example.com ",
    ])
      expect(addressesIn(text)).toEqual({
        good: ["ana@example.com", "rui@example.pt"],
        refused: [],
      });
    expect(addressesIn("  ")).toEqual({ good: [], refused: [] });
  });

  it("names what cannot be written to", () => {
    expect(
      addressesIn("ana@example.com ana@example ana.example.com ana@@example.com ana@.com <x@y.z>"),
    ).toEqual({
      good: ["ana@example.com"],
      refused: ["ana@example", "ana.example.com", "ana@@example.com", "ana@.com", "<x@y.z>"],
    });
  });
});
