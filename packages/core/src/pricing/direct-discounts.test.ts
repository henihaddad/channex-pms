import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { DEFAULT_PRICING, MAX_DISCOUNT_BPS, type PricingDiscounts } from "./defaults.js";
import { bestDirectDiscount, directDiscounts } from "./direct-discounts.js";

const d: PricingDiscounts = {
  weeklyBps: 800,
  monthlyBps: 2000,
  earlyBirdBps: 1000,
  earlyBirdDays: 90,
  lastMinuteBps: 1500,
  lastMinuteDays: 3,
};

describe("discounts of a direct booking (spec 10 §10.5a)", () => {
  it.each([
    [{ nights: 6, daysAhead: 30 }, null],
    [{ nights: 7, daysAhead: 30 }, "weekly"],
    [{ nights: 27, daysAhead: 30 }, "weekly"],
    [{ nights: 28, daysAhead: 30 }, "monthly"],
    [{ nights: 2, daysAhead: 90 }, "early_bird"],
    [{ nights: 2, daysAhead: 89 }, null],
    [{ nights: 2, daysAhead: 3 }, "last_minute"],
    [{ nights: 2, daysAhead: 0 }, "last_minute"],
    [{ nights: 2, daysAhead: 4 }, null],
    // only the largest counts
    [{ nights: 7, daysAhead: 120 }, "early_bird"],
    [{ nights: 7, daysAhead: 1 }, "last_minute"],
    [{ nights: 30, daysAhead: 1 }, "monthly"],
  ] as const)("%j earns %s", (stay, kind) => {
    expect(bestDirectDiscount(stay, d)?.kind ?? null).toBe(kind);
  });

  it("gives nothing when nothing is set, and nothing for a zero", () => {
    expect(bestDirectDiscount({ nights: 30, daysAhead: 0 }, DEFAULT_PRICING.discounts)).toBeNull();
    expect(bestDirectDiscount({ nights: 7, daysAhead: 30 }, { ...d, weeklyBps: 0 })).toBeNull();
  });

  it("a week stays worth it when the monthly discount is smaller", () => {
    expect(bestDirectDiscount({ nights: 30, daysAhead: 30 }, { ...d, monthlyBps: 500 })).toEqual({
      kind: "weekly",
      bps: 800,
      threshold: 7,
    });
  });

  it("never adds discounts up: what counts is one of the settings", () => {
    const bps = fc.option(fc.integer({ min: 0, max: MAX_DISCOUNT_BPS }), { nil: null });
    fc.assert(
      fc.property(
        fc.record({
          weeklyBps: bps,
          monthlyBps: bps,
          earlyBirdBps: bps,
          earlyBirdDays: fc.integer({ min: 1, max: 365 }),
          lastMinuteBps: bps,
          lastMinuteDays: fc.integer({ min: 1, max: 30 }),
        }),
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 0, max: 400 }),
        (set, nights, daysAhead) => {
          const all = directDiscounts({ nights, daysAhead }, set);
          const best = bestDirectDiscount({ nights, daysAhead }, set);
          expect(best?.bps ?? 0).toBe(Math.max(0, ...all.map((x) => x.bps)));
          expect([set.weeklyBps, set.monthlyBps, set.earlyBirdBps, set.lastMinuteBps, 0]).toContain(
            best?.bps ?? 0,
          );
        },
      ),
    );
  });
});
