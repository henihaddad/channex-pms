import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chargesThatCount, OUR_CHARGES, ourCharge } from "./charges.js";

const line = (kind: string, description: string, amountMinor: number) => ({
  kind,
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
    ).toEqual([
      { kind: "extra", description: "Parking", times: 1, amountMinor: 800 },
      { kind: "cancellation_fee", description: "Cancellation fee", times: 1, amountMinor: 5_000 },
    ]);
  });

  it("says how often the same thing is on the bill, without the one that was taken off", () => {
    expect(
      chargesThatCount([
        line("extra", "Breakfast", 1_200),
        line("extra", "Breakfast", 1_200),
        line("extra", "Breakfast", 1_200),
        line("extra", "Breakfast", -1_200),
        line("adjustment", "Goodwill", -500),
      ]),
    ).toEqual([
      { kind: "extra", description: "Breakfast", times: 2, amountMinor: 2_400 },
      { kind: "adjustment", description: "Goodwill", times: 1, amountMinor: -500 },
    ]);
  });

  it("knows the lines we write ourselves from those a host described", () => {
    for (const [kind, description] of Object.entries(OUR_CHARGES))
      expect(ourCharge({ kind, description })).toBe(kind);
    // a host's own words stay as they are, also under a kind we use ourselves
    expect(ourCharge({ kind: "tourist_tax", description: "Two adults, three nights" })).toBeNull();
    expect(ourCharge({ kind: "extra", description: "City tax" })).toBeNull();
    expect(ourCharge({ kind: "toString", description: "City tax" })).toBeNull();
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
    let gone = 0;
    let twice = 0;
    fc.assert(
      fc.property(arb, (lines) => {
        const shown = chargesThatCount(lines);
        const sum = (of: ReadonlyArray<{ amountMinor: number }>) =>
          of.reduce((n, l) => n + l.amountMinor, 0);
        expect(sum(shown)).toBe(sum(lines));
        expect(shown.every((l) => l.amountMinor !== 0 && l.times >= 1)).toBe(true);
        const kinds = new Set(lines.map((l) => `${l.kind} ${l.description}`));
        if (shown.length < kinds.size) gone++;
        if (shown.some((l) => l.times > 1)) twice++;
      }),
      { seed: 11, numRuns: 400 },
    );
    expect(
      [gone, twice].every((n) => n > 40),
      `${gone} gone, ${twice} twice`,
    ).toBe(true);
  });
});
