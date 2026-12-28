import { describe, expect, it } from "vitest";
import { monthBars } from "./month-bars";

// December 2026 begins on a Tuesday
const FIRST = "2026-12-01";
const LAST = "2026-12-31";
const bars = (...stays: Array<[string, string]>) =>
  monthBars(
    stays.map(([from, to]) => ({ from, to })),
    FIRST,
    LAST,
  );

describe("stays as bars on a month", () => {
  it("covers the nights of a stay, not the day of departure", () => {
    expect(bars(["2026-12-08", "2026-12-11"])).toMatchObject([
      { week: 1, column: 1, nights: 3, lane: 0, starts: true, ends: true },
    ]);
  });

  it("breaks at the end of a week and goes on in the next", () => {
    expect(bars(["2026-12-12", "2026-12-16"])).toMatchObject([
      { week: 1, column: 5, nights: 2, starts: true, ends: false },
      { week: 2, column: 0, nights: 2, starts: false, ends: true },
    ]);
  });

  it("does not begin or end where the month does", () => {
    expect(bars(["2026-11-28", "2026-12-03"], ["2026-12-30", "2027-01-04"])).toMatchObject([
      { week: 0, column: 1, nights: 2, starts: false, ends: true },
      { week: 4, column: 2, nights: 2, starts: true, ends: false },
    ]);
  });

  it("leaves out what does not touch the month", () => {
    // left on the 1st: the last night was in November
    expect(bars(["2026-11-20", "2026-12-01"], ["2027-01-01", "2027-01-05"])).toEqual([]);
  });

  it("puts one guest after another in one line, and two on the same night in two", () => {
    expect(
      bars(["2026-12-08", "2026-12-10"], ["2026-12-10", "2026-12-12"]).map((b) => b.lane),
    ).toEqual([0, 0]);
    expect(
      bars(["2026-12-08", "2026-12-10"], ["2026-12-09", "2026-12-12"]).map((b) => b.lane),
    ).toEqual([0, 1]);
  });
});
