import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { changesOf, newPrice } from "./lower";
import type { EmptyPlace } from "@/server/today";

const eur = { currency: "EUR", floorMinor: null };
const night = (
  nowMinor: number,
  toMinor: number | null = null,
  toMinStay: number | null = null,
) => ({
  nowMinor,
  toMinor,
  toMinStay,
});

describe("a better price for an empty night", () => {
  it("takes smart pricing's own figure as it is, with its shorter minimum stay", () => {
    expect(newPrice(eur, night(9500, 8400), "tips")).toEqual({ toMinor: 8400, minStay: null });
    expect(newPrice(eur, night(9500, null, 1), "tips")).toEqual({ toMinor: 9500, minStay: 1 });
    expect(newPrice(eur, night(9500), "tips")).toBeNull();
  });

  it("cuts to whole money, in every currency", () => {
    expect(newPrice(eur, night(9500), "ten")).toEqual({ toMinor: 8600, minStay: null });
    expect(newPrice(eur, night(9500), "twenty")).toEqual({ toMinor: 7600, minStay: null });
    expect(newPrice({ currency: "JPY", floorMinor: null }, night(12000), "ten")).toEqual({
      toMinor: 10800,
      minStay: null,
    });
  });

  it("stops at the host's lowest price, and says nothing when that is today's", () => {
    const kept = { currency: "EUR", floorMinor: 9000 };
    expect(newPrice(kept, night(9500), "twenty")).toEqual({ toMinor: 9000, minStay: null });
    expect(newPrice(kept, night(9000), "twenty")).toBeNull();
  });

  it("only ever goes down, to a positive whole amount, and never under the floor", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.option(fc.integer({ min: 100, max: 5_000_000 }), { nil: null }),
        fc.constantFrom("ten" as const, "twenty" as const),
        fc.constantFrom("EUR", "JPY", "TND"),
        (nowMinor, floorMinor, how, currency) => {
          const next = newPrice({ currency, floorMinor }, night(nowMinor), how);
          if (!next) return;
          expect(Number.isInteger(next.toMinor)).toBe(true);
          expect(next.toMinor).toBeGreaterThan(0);
          expect(next.toMinor).toBeLessThan(nowMinor);
          expect(next.toMinor).toBeGreaterThanOrEqual(floorMinor ?? 0);
        },
      ),
    );
  });

  it("leaves out the places that are not ticked", () => {
    const place = (ratePlanId: string): EmptyPlace => ({
      ratePlanId,
      propertyId: ratePlanId,
      place: ratePlanId,
      currency: "EUR",
      on: false,
      floorMinor: null,
      nights: [
        {
          date: "2026-12-28",
          free: 1,
          units: 1,
          nowMinor: 9500,
          toMinor: 8400,
          minStay: 1,
          toMinStay: null,
          why: null,
        },
      ],
    });
    const changes = changesOf([place("a"), place("b")], "tips", new Set(["b"]));
    expect(changes).toEqual([
      { ratePlanId: "a", date: "2026-12-28", nowMinor: 9500, toMinor: 8400, minStay: null },
    ]);
  });
});
