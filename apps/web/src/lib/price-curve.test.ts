import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import type { CurveNight } from "@pms/core";
import { chartScale, chartStart, monthMarks, stepPath } from "./price-curve";

const night = (own: number | null, rate: number | null = own): CurveNight => ({
  date: "2027-01-01",
  own,
  rate,
  ownMinStay: 1,
  minStay: 1,
  steps: [],
  stopped: null,
  kept: null,
});

describe("chartScale", () => {
  it("frames every price with a few round ones", () => {
    const s = chartScale([night(12000, 13400), night(9000)], "EUR")!;
    expect(s.ticks).toEqual([8000, 10000, 12000, 14000]);
    expect(s.y(14000)).toBe(0);
    expect(s.y(8000)).toBe(100);
  });

  it("frames a flat price, and says so when there is none", () => {
    expect(chartScale([night(10000)], "EUR")!.ticks.length).toBeGreaterThan(1);
    expect(chartScale([night(null)], "EUR")).toBeNull();
  });

  it("keeps every price inside the plot, with two to six lines", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 50_000_000 }), { minLength: 1, maxLength: 90 }),
        fc.constantFrom("EUR", "JPY", "KWD"),
        (prices, currency) => {
          const s = chartScale(
            prices.map((p) => night(p)),
            currency,
          )!;
          expect(s.ticks.length).toBeGreaterThanOrEqual(2);
          expect(s.ticks.length).toBeLessThanOrEqual(6);
          for (const p of prices) {
            expect(s.y(p)).toBeGreaterThanOrEqual(0);
            expect(s.y(p)).toBeLessThanOrEqual(100);
          }
        },
      ),
    );
  });
});

describe("stepPath", () => {
  it("draws a staircase and leaves a gap where there is no price", () => {
    expect(stepPath([10, 20, null, 30], (v) => v)).toBe("M0 10H1V20H2M3 30H4");
  });
});

describe("monthMarks", () => {
  const from = (iso: string, n: number) =>
    Array.from({ length: n }, (_, i) =>
      new Date(Date.parse(`${iso}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
    );

  it("names the first night's month and each month that starts", () => {
    expect(monthMarks(from("2027-01-10", 60)).map((m) => m.month)).toEqual([1, 2, 3]);
  });

  it("drops a first name the next month would touch", () => {
    expect(monthMarks(from("2026-12-28", 90)).map((m) => [m.index, m.month])).toEqual([
      [4, 1],
      [35, 2],
      [63, 3],
    ]);
  });
});

describe("chartStart", () => {
  const year = Array.from({ length: 365 }, () => night(10_000));
  const at = (i: number) => chartStart(year, (n) => n === year[i]);

  it("opens on today while the nights it is about are in view", () => {
    expect(at(0)).toBe(0);
    expect(at(59)).toBe(0);
    expect(chartStart(year, () => false)).toBe(0);
  });

  it("opens a week before a season that starts later", () => {
    expect(at(170)).toBe(163);
  });
});
