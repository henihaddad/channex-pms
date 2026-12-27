import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chargesThatCount } from "./price-lines";

const line = (kind: string, description: string, amountMinor: number) => ({
  kind: kind as "extra",
  description,
  amountMinor,
});

describe("the charges a bill is explained with (spec 08 §8.9)", () => {
  it("leaves out what was taken off again, and the nights, which are the price", () => {
    expect(
      chargesThatCount([
        line("room", "Double", 10_000),
        line("extra", "Breakfast", 1_200),
        line("extra", "Parking", 800),
        line("extra", "Breakfast", -1_200),
        line("cancellation_fee", "Cancellation fee", 5_000),
      ]),
    ).toEqual([line("extra", "Parking", 800), line("cancellation_fee", "Cancellation fee", 5_000)]);
  });

  it("adds up to what the lines add up to, whatever was reversed", () => {
    const arb = fc.array(
      fc.record({
        kind: fc.constantFrom("extra", "tax", "damage"),
        description: fc.constantFrom("A", "B"),
        amountMinor: fc.integer({ min: -3, max: 3 }),
      }),
      { maxLength: 12 },
    );
    let dropped = 0;
    fc.assert(
      fc.property(arb, (all) => {
        const lines = all.map((l) => line(l.kind, l.description, l.amountMinor));
        const shown = chargesThatCount(lines);
        const sum = (of: Array<{ amountMinor: number }>) =>
          of.reduce((n, l) => n + l.amountMinor, 0);
        expect(sum(shown)).toBe(sum(lines));
        expect(shown.every((l) => l.amountMinor !== 0)).toBe(true);
        const kinds = new Set(lines.map((l) => `${l.kind} ${l.description}`));
        if (shown.length < kinds.size) dropped++;
      }),
      { seed: 11 },
    );
    expect(dropped).toBeGreaterThan(20);
  });
});
