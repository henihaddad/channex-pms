import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { disagreement, type RateCell, type RestrictionValues } from "./ari.js";
import { cellChange, putBack, stillSo, takeBack, takeBackCells } from "./history.js";

const nights = fc.integer({ min: 1, max: 30 });
const values: fc.Arbitrary<RestrictionValues> = fc.record(
  {
    rate: fc.integer({ min: 1, max: 100_000 }),
    minStay: nights,
    minStayArrival: nights,
    minStayThrough: nights,
    maxStay: fc.integer({ min: 0, max: 30 }),
    closedToArrival: fc.boolean(),
    closedToDeparture: fc.boolean(),
    stopSell: fc.boolean(),
  },
  { requiredKeys: ["rate"] },
);

describe("what a write changed on a night (CAL-8)", () => {
  it("names what moved, with what it was and what it became", () => {
    expect(
      cellChange({ rate: 12000, minStay: 2 }, { rate: 13000, minStay: 2, stopSell: true }),
    ).toEqual({ rate: [12000, 13000], stopSell: [false, true] });
    expect(cellChange({}, { rate: 9000 })).toEqual({ rate: [null, 9000] });
    expect(cellChange({ rates: { 1: 80, 2: 100 } }, { rates: { 1: 80, 2: 120 } })).toEqual({
      rates: [
        { 1: 80, 2: 100 },
        { 1: 80, 2: 120 },
      ],
    });
  });

  it("does not call it a change when a rule that says nothing is written down", () => {
    expect(
      cellChange(
        { rate: 12000 },
        { rate: 12000, minStay: 1, maxStay: 0, stopSell: false, closedToArrival: false },
      ),
    ).toBeNull();
  });

  it("tells a minimum for arriving only where the night has one of its own", () => {
    expect(cellChange({ minStay: 3 }, { minStay: 4 })).toEqual({ minStay: [3, 4] });
    expect(cellChange({ minStay: 3 }, { minStay: 3, minStayArrival: 3 })).toBeNull();
    const change = cellChange({ minStay: 3 }, { minStay: 3, minStayArrival: 5 })!;
    expect(change).toEqual({ minStayArrival: [3, 5] });
    expect(putBack(change, { minStay: 3, minStayArrival: 5 })).toEqual({ minStayArrival: 3 });
  });

  it("can always put a night back to what it was, for a guest and for a channel", () => {
    fc.assert(
      fc.property(values, values, (before, write) => {
        const after = { ...before, ...write };
        const change = cellChange(before, after);
        if (change === null) return;
        expect(stillSo(change, after)).toBe(true);
        const back = putBack(change, after)!;
        expect(Object.values(back).every((v) => v !== null && v !== undefined)).toBe(true);
        const again = { ...after, ...back };
        expect(cellChange(before, again)).toBeNull();
        expect(disagreement(again, before)).toEqual([]);
        // it is there now: nothing left to put back, and no longer what the change had made of it
        expect(putBack(change, again)).toBeNull();
        expect(stillSo(change, again)).toBe(false);
      }),
    );
  });

  it("leaves alone what the change did not touch, and what somebody decided since", () => {
    const change = cellChange({ rate: 10000 }, { rate: 12000 })!;
    expect(putBack(change, { rate: 15000, minStay: 4 })).toEqual({ rate: 10000 });
    expect(stillSo(change, { rate: 15000 })).toBe(false);
    expect(stillSo(change, { rate: 12000, minStay: 4 })).toBe(true);
  });

  it("never takes a price away: a night on sale has one", () => {
    const first = cellChange({}, { rate: 9000, minStay: 2 })!;
    expect(putBack(first, { rate: 9000, minStay: 2 })).toBeNull();
  });

  it("takes a whole write back, but no night that is over or that somebody changed since", () => {
    const up = cellChange({ rate: 10000, minStay: 2 }, { rate: 12000, minStay: 2 })!;
    const first = cellChange({}, { rate: 12000 })!;
    const nights = {
      "2026-10-05": up,
      "2026-10-04": up,
      "2026-10-03": up,
      "2026-10-02": up,
      "2026-10-06": first,
    };
    const now = new Map<string, RestrictionValues>([
      ["2026-10-02", { rate: 12000 }],
      ["2026-10-03", { rate: 12000, minStay: 5 }], // its minimum stay is another matter
      ["2026-10-04", { rate: 12500 }],
      ["2026-10-05", { rate: 12000 }],
      ["2026-10-06", { rate: 12000 }],
    ]);
    expect(takeBack(nights, now, "2026-10-03")).toEqual({
      nights: [
        { date: "2026-10-03", values: { rate: 10000 } },
        { date: "2026-10-05", values: { rate: 10000 } },
      ],
      kept: 2,
      over: 1,
    });
    // a night the calendar does not have any more has nothing to go back to
    expect(takeBack({ "2026-10-05": up }, new Map(), "2026-10-03").nights).toEqual([]);
    // the one night somebody looks at goes back, whatever has been done to it since
    expect(takeBack(nights, now, "2026-10-03", "2026-10-04")).toEqual({
      nights: [{ date: "2026-10-04", values: { rate: 10000 } }],
      kept: 0,
      over: 0,
    });
    expect(takeBack(nights, now, "2026-10-03", "2026-10-02")).toEqual({
      nights: [],
      kept: 0,
      over: 1,
    });
  });

  it("takes back a write over several rate plans, plan by plan, and counts the nights that stay", () => {
    const cell = (ratePlanId: string, day: number, values: RestrictionValues): RateCell => ({
      ratePlanId,
      date: `2026-10-0${String(day)}`,
      values,
    });
    const wrote = [2, 4, 5].flatMap((d) => ["a", "b"].map((p) => cell(p, d, { minStay: 2 })));
    const before = wrote.map((c) => ({ ...c, values: { minStay: c.ratePlanId === "a" ? 3 : 4 } }));
    const now = new Map<string, RestrictionValues>(
      wrote.map((c) => [`${c.ratePlanId}|${c.date}`, { rate: 9000, minStay: 2 }]),
    );
    now.set("a|2026-10-05", { rate: 9000, minStay: 5 });
    now.set("b|2026-10-05", { rate: 9000, minStay: 5 });
    expect(takeBackCells(wrote, before, now, "2026-10-03")).toEqual({
      cells: [cell("a", 4, { minStay: 3 }), cell("b", 4, { minStay: 4 })],
      kept: 1,
    });
  });
});
