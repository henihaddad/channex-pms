import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import { gapMinStay, unsellableGaps, type GapNight } from "./gaps.js";

/** "x" is a booked night, a digit a free one with that minimum stay. */
const nights = (s: string): GapNight[] =>
  [...s].map((c, i) => ({
    date: LocalDate.parse("2026-10-01").plusDays(i).toString(),
    free: c !== "x",
    minStay: c === "x" ? 3 : Number(c),
  }));

describe("unsellableGaps", () => {
  it("finds the nights between two stays that the minimum stay keeps empty", () => {
    expect(unsellableGaps(nights("xx33xx"))).toEqual([
      { from: "2026-10-03", to: "2026-10-04", nights: 2, minStay: 3 },
    ]);
  });
  it("leaves a gap alone when a guest can arrive on one of its nights", () => {
    expect(unsellableGaps(nights("x333x"))).toEqual([]);
    expect(unsellableGaps(nights("x31x"))).toEqual([]);
    expect(unsellableGaps(nights("x32x"))).toEqual([
      { from: "2026-10-02", to: "2026-10-03", nights: 2, minStay: 2 },
    ]);
  });
  it("does not call an open end a gap", () => {
    expect(unsellableGaps(nights("33x"))).toEqual([]);
    expect(unsellableGaps(nights("x33"))).toEqual([]);
    expect(unsellableGaps([])).toEqual([]);
  });
  it("counts a night closed to arrival as one nobody can start on", () => {
    const g = nights("x1x");
    g[1]!.closedToArrival = true;
    expect(unsellableGaps(g)).toHaveLength(1);
  });
  it("is fixed by the minimum stay it proposes (property)", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("x", "1", "2", "3", "5"), { maxLength: 40 }), (s) => {
        const before = nights(s.join(""));
        const gaps = unsellableGaps(before);
        const after = before.map((n) => {
          const g = gaps.find((x) => n.date >= x.from && n.date <= x.to);
          return g ? { ...n, minStay: gapMinStay(g.nights, n.minStay) } : n;
        });
        expect(unsellableGaps(after)).toEqual([]);
      }),
    );
  });
});
