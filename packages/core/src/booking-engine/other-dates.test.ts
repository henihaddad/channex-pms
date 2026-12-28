import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import { askedDates, OTHER_DATES_WITHIN, otherStays } from "./other-dates.js";
import { searchOffers } from "./search.js";
import type { SearchableRoomType, SearchQuery } from "./types.js";

const today = "2026-10-01";

describe("the dates a guest asks for", () => {
  it("takes two days in order from today on", () => {
    expect(askedDates("2026-10-01", "2026-10-02", today)).toEqual({
      dates: { arrivalDate: "2026-10-01", departureDate: "2026-10-02" },
      problem: null,
    });
  });

  it("says what is wrong, and takes a broken link for one without dates", () => {
    expect(askedDates("2026-10-05", undefined, today).problem).toBe("one_date");
    expect(askedDates("2026-10-05", "2026-10-05", today).problem).toBe("order");
    expect(askedDates("2026-09-30", "2026-10-03", today).problem).toBe("past");
    expect(askedDates(undefined, "", today)).toEqual({ dates: null, problem: null });
    expect(askedDates("2026-02-30", "soon", today)).toEqual({ dates: null, problem: null });
  });
});

/** One flat, €100 a night, over 80 nights from 12 September: which nights are free, and the minimum. */
const flat = (free: (day: number) => boolean, minStay = 1): SearchableRoomType => {
  const start = LocalDate.parse("2026-09-12");
  const dates = Array.from({ length: 80 }, (_, i) => start.plusDays(i).toString());
  return {
    roomTypeId: "rt",
    title: "Flat",
    maxOccupancy: 2,
    availability: new Map(dates.map((d, i) => [d, free(i) ? 1 : 0])),
    ratePlans: [
      {
        ratePlanId: "rp",
        title: "Standard",
        currency: "EUR",
        directOnly: false,
        mealPlan: null,
        cells: dates.map((date) => ({
          ratePlanId: "rp",
          date,
          values: { rate: 10_000, minStayArrival: minStay },
        })),
      },
    ],
  };
};
const day = (iso: string): number => LocalDate.parse("2026-09-12").daysUntil(LocalDate.parse(iso));
const ask = (arrivalDate: string, departureDate: string): SearchQuery => ({
  arrivalDate,
  departureDate,
  adults: 2,
  children: 0,
});
const told = (rt: SearchableRoomType, q: SearchQuery) =>
  otherStays("p", [rt], q, today).map((s) => [s.how, s.arrivalDate, s.departureDate]);

describe("something else when the dates are taken", () => {
  it("offers the free part, and the same length before and after", () => {
    // 12 to 14 October are taken; four nights from the 10th were asked for
    const rt = flat((i) => i < day("2026-10-12") || i > day("2026-10-14"));
    expect(told(rt, ask("2026-10-10", "2026-10-14"))).toEqual([
      ["shorter", "2026-10-10", "2026-10-12"],
      ["earlier", "2026-10-08", "2026-10-12"],
      ["later", "2026-10-15", "2026-10-19"],
    ]);
  });

  it("offers the nights that reach the minimum stay", () => {
    expect(
      told(
        flat(() => true, 3),
        ask("2026-10-10", "2026-10-12"),
      ),
    ).toEqual([["longer", "2026-10-10", "2026-10-13"]]);
  });

  it("never offers a day that is gone, nor anything when the place is too small", () => {
    const rt = flat((i) => i < day("2026-10-02") || i > day("2026-11-10"));
    expect(told(rt, ask("2026-10-02", "2026-10-05"))).toEqual([]);
    expect(
      told(
        flat(() => true),
        { ...ask("2026-10-10", "2026-10-12"), adults: 5 },
      ),
    ).toEqual([]);
  });

  it("only offers what can be booked, near enough and from today on", () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 80, maxLength: 80 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 4 }),
        (free, at, nights, minStay) => {
          const rt = flat((i) => free[i]!, minStay);
          const from = LocalDate.parse(today).plusDays(at);
          const q = ask(from.toString(), from.plusDays(nights).toString());
          for (const s of otherStays("p", [rt], q, today)) {
            const arrival = LocalDate.parse(s.arrivalDate);
            const length = arrival.daysUntil(LocalDate.parse(s.departureDate));
            expect(searchOffers("p", [rt], { ...q, ...s })).not.toHaveLength(0);
            expect(s.arrivalDate >= today).toBe(true);
            expect(Math.abs(from.daysUntil(arrival))).toBeLessThanOrEqual(OTHER_DATES_WITHIN);
            if (s.how === "earlier" || s.how === "later") expect(length).toBe(nights);
            if (s.how === "shorter") expect(length).toBeLessThan(nights);
            if (s.how === "longer") expect(length).toBeGreaterThan(nights);
          }
        },
      ),
    );
  });
});
