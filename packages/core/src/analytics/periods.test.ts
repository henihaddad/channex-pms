import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DateRange, LocalDate } from "../index.js";
import {
  isReportPeriod,
  nightsByMonth,
  periodRange,
  REPORT_PERIODS,
  yearBefore,
  type ReportPeriod,
} from "./periods.js";

const anyDay = fc.integer({ min: 0, max: 20_000 }).map((n) => LocalDate.of(2000, 1, 1).plusDays(n));
const range = (p: ReportPeriod, iso: string) => periodRange(p, LocalDate.parse(iso)).toString();

describe("the periods of a report", () => {
  it("are what somebody means on 28 December 2026, a Monday", () => {
    const on = (p: ReportPeriod) => range(p, "2026-12-28");
    expect(on("today")).toBe("[2026-12-28, 2026-12-29)");
    expect(on("tomorrow")).toBe("[2026-12-29, 2026-12-30)");
    expect(on("yesterday")).toBe("[2026-12-27, 2026-12-28)");
    expect(on("next_7")).toBe("[2026-12-28, 2027-01-04)");
    expect(on("last_7")).toBe("[2026-12-22, 2026-12-29)");
    // on a Monday morning, last week is the seven days that ended yesterday
    expect(on("last_week")).toBe("[2026-12-21, 2026-12-28)");
    expect(on("this_month")).toBe("[2026-12-01, 2027-01-01)");
    expect(on("next_month")).toBe("[2027-01-01, 2027-02-01)");
    expect(on("last_month")).toBe("[2026-11-01, 2026-12-01)");
    expect(on("this_quarter")).toBe("[2026-10-01, 2027-01-01)");
    expect(on("last_quarter")).toBe("[2026-07-01, 2026-10-01)");
    expect(on("this_year")).toBe("[2026-01-01, 2027-01-01)");
    expect(on("last_year")).toBe("[2025-01-01, 2026-01-01)");
    expect(on("last_12_months")).toBe("[2026-01-01, 2027-01-01)");
  });

  it("cross the new year and a leap day", () => {
    expect(range("last_month", "2027-01-15")).toBe("[2026-12-01, 2027-01-01)");
    expect(range("last_quarter", "2027-02-10")).toBe("[2026-10-01, 2027-01-01)");
    expect(range("last_week", "2027-01-03")).toBe("[2026-12-21, 2026-12-28)");
    expect(range("last_12_months", "2028-02-29")).toBe("[2027-03-01, 2028-03-01)");
    expect(periodRange("this_month", LocalDate.parse("2028-02-29")).nights()).toBe(29);
  });

  it("hold today, touch today or lie next to each other, whatever the day", () => {
    fc.assert(
      fc.property(anyDay, (today) => {
        const at = (p: ReportPeriod): DateRange => periodRange(p, today);
        for (const p of [
          "today",
          "next_7",
          "next_30",
          "next_90",
          "last_7",
          "last_30",
          "last_90",
          "this_month",
          "this_quarter",
          "this_year",
          "last_12_months",
        ] as const)
          expect(at(p).contains(today)).toBe(true);
        for (const p of ["tomorrow", "yesterday", "last_week", "last_month", "next_month"] as const)
          expect(at(p).contains(today)).toBe(false);
        for (const [before, after] of [
          ["yesterday", "today"],
          ["today", "tomorrow"],
          ["last_month", "this_month"],
          ["this_month", "next_month"],
          ["last_quarter", "this_quarter"],
          ["last_year", "this_year"],
        ] as const)
          expect(at(before).end.equals(at(after).start)).toBe(true);
        expect(at("last_week").start.dayOfWeek).toBe(1);
        expect(at("last_week").nights()).toBe(7);
        expect(at("last_week").end.daysUntil(today)).toBeLessThan(7);
        const starts = [...at("last_12_months").dates()].filter((d) => d.day === 1);
        expect(starts).toHaveLength(12);
        for (const [p, n] of [
          ["last_7", 7],
          ["last_30", 30],
          ["last_90", 90],
          ["next_7", 7],
          ["next_30", 30],
          ["next_90", 90],
        ] as const)
          expect(at(p).nights()).toBe(n);
      }),
      { numRuns: 300 },
    );
  });

  it("are told from anything else in an address", () => {
    expect(REPORT_PERIODS.every(isReportPeriod)).toBe(true);
    expect(["", "last_8", "toString", null, 7].some(isReportPeriod)).toBe(false);
  });

  it("are told month by month, every night once", () => {
    const months = (first: string, end: string) =>
      Object.fromEntries(nightsByMonth(DateRange.parse(first, end)));
    expect(months("2026-12-29", "2027-02-02")).toEqual({
      "2026-12": 3,
      "2027-01": 31,
      "2027-02": 1,
    });
    expect(months("2028-02-01", "2028-03-01")).toEqual({ "2028-02": 29 });
    fc.assert(
      fc.property(anyDay, fc.integer({ min: 1, max: 800 }), (first, nights) => {
        const range = DateRange.of(first, first.plusDays(nights));
        const counted = new Map<string, number>();
        for (const d of range.dates()) {
          const month = d.toString().slice(0, 7);
          counted.set(month, (counted.get(month) ?? 0) + 1);
        }
        expect([...nightsByMonth(range)]).toEqual([...counted]);
      }),
    );
  });

  it("have the same days a year earlier: whole months stay whole", () => {
    const before = (first: string, end: string) =>
      yearBefore(DateRange.parse(first, end)).toString();
    expect(before("2026-12-01", "2027-01-01")).toBe("[2025-12-01, 2026-01-01)");
    expect(before("2026-12-28", "2026-12-29")).toBe("[2025-12-28, 2025-12-29)");
    // a February with its 29th against one without, and the other way round
    expect(before("2028-02-01", "2028-03-01")).toBe("[2027-02-01, 2027-03-01)");
    expect(before("2029-02-01", "2029-03-01")).toBe("[2028-02-01, 2028-03-01)");
    expect(before("2028-02-29", "2028-03-01")).toBe("[2027-02-28, 2027-03-01)");
    fc.assert(
      fc.property(anyDay, fc.integer({ min: 1, max: 800 }), (first, nights) => {
        const then = yearBefore(DateRange.of(first, first.plusDays(nights)));
        expect(Math.abs(then.nights() - nights)).toBeLessThanOrEqual(1);
        expect(then.start.daysUntil(first)).toBeGreaterThanOrEqual(365);
        expect(then.start.daysUntil(first)).toBeLessThanOrEqual(366);
      }),
    );
  });
});
