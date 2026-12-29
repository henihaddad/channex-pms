import { describe, expect, it } from "vitest";
import { amounts } from "./finance";

describe("amounts", () => {
  it("is one sum for the statements of an owner with two homes", () => {
    const statements = [
      { currency: "EUR", minor: 101_200 },
      { currency: "EUR", minor: 45_050 },
    ];
    expect(amounts(statements, "EUR")).toBe("€1,462.50");
  });

  it("keeps two currencies apart, each with its own sum", () => {
    const mixed = [
      { currency: "EUR", minor: 100_000 },
      { currency: "JPY", minor: 12_000 },
      { currency: "EUR", minor: 20_000 },
    ];
    expect(amounts(mixed, "EUR")).toBe("€1,200 · ¥12,000");
  });

  it("is nothing in the currency of the page when there is nothing", () => {
    expect(amounts([], "USD")).toBe("$0");
  });
});
