import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inForce, settled, toTell, type RestrictionValues } from "./ari.js";
import { planBulkUpdate, type BulkOp } from "./bulk.js";
import { alreadyBack, beforeChange, nightChange } from "./history.js";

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
  { requiredKeys: [] },
);

describe("what a write changed on a night (CAL-8)", () => {
  it("names what moved, with what it was and what it became", () => {
    expect(
      nightChange({ rate: 12000, minStay: 2 }, { rate: 13000, minStay: 2, stopSell: true }),
    ).toEqual({ rate: [12000, 13000], stopSell: [false, true] });
    expect(nightChange({}, { rate: 9000 })).toEqual({ rate: [null, 9000] });
  });

  it("does not call it a change when a rule that says nothing is written down", () => {
    expect(
      nightChange(
        { rate: 12000 },
        { rate: 12000, minStay: 1, maxStay: 0, stopSell: false, closedToArrival: false },
      ),
    ).toBeNull();
  });

  it("can always put a night back to what it was, in values a channel accepts", () => {
    fc.assert(
      fc.property(values, values, (before, write) => {
        const after = { ...before, ...write };
        const change = nightChange(before, after);
        if (change === null) return;
        const back = beforeChange(change);
        expect(nightChange(before, { ...after, ...back })).toBeNull();
        expect(alreadyBack(change, after)).toBe(false);
        expect(alreadyBack(change, { ...after, ...back })).toBe(true);
        for (const rule of ["minStay", "maxStay", "stopSell", "closedToArrival"] as const)
          if (rule in back) expect(back[rule]).not.toBeNull();
      }),
    );
  });

  it("spells a cleared rule out, and leaves what was never mentioned alone", () => {
    const cleared = { maxStay: null, minStay: null, stopSell: null } as unknown;
    expect(settled(cleared as RestrictionValues)).toEqual({
      maxStay: 0,
      minStay: 1,
      stopSell: false,
    });
    expect(settled({ rate: 12000 })).toEqual({ rate: 12000 });
  });

  it("tells a channel no empty value: a cleared arrival rule follows the minimum stay again", () => {
    const night = { rate: 12000, minStay: 3, minStayArrival: null, maxStay: null, rates: null };
    expect(toTell(night as unknown as RestrictionValues)).toEqual({
      rate: 12000,
      minStay: 3,
      maxStay: 0,
    });
    expect(toTell({ minStayThrough: null } as unknown as RestrictionValues)).toEqual({
      minStay: 1,
    });
    fc.assert(
      fc.property(values, fc.subarray(["minStay", "minStayArrival", "maxStay"]), (v, cleared) => {
        const row = { ...v, ...Object.fromEntries(cleared.map((k) => [k, null])) };
        const told = toTell(row);
        expect(Object.values(told).every((x) => x !== null && x !== undefined)).toBe(true);
        // telling it changes nothing about what a guest meets
        expect(inForce(told)).toEqual(inForce(row));
      }),
    );
  });

  it("reads our short note of a night and the channel's full answer as the same night", () => {
    // GET /restrictions as recorded on staging (fixtures/recorded/get_restrictions_200.json)
    const answered = {
      rate: 12345,
      minStay: 2,
      minStayArrival: 2,
      minStayThrough: 2,
      maxStay: 0,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: false,
    };
    expect(inForce({ rate: 12345, minStay: 2, stopSell: false })).toEqual(inForce(answered));
    expect(inForce({ rate: 12345, minStay: 2 })).not.toEqual(inForce({ ...answered, maxStay: 7 }));
    expect(inForce({ rate: 12345, minStay: 2, minStayArrival: 4 })).not.toEqual(inForce(answered));
  });
});

describe("clearing a rule on many nights (BULK-1, BULK-2)", () => {
  const plan = (current: RestrictionValues[], ops: BulkOp[]) =>
    planBulkUpdate(
      {
        dateFrom: "2027-01-01",
        dateTo: `2027-01-0${String(current.length)}`,
        ratePlanIds: ["p"],
        ops,
        horizonEnd: "2028-01-01",
      },
      new Map(current.map((v, i) => [`p|2027-01-0${String(i + 1)}`, v])),
    );

  it("takes a maximum stay away, and counts only the nights that had one", () => {
    const p = plan(
      [{ rate: 1, maxStay: 7 }, { rate: 1 }, { rate: 1, maxStay: 0 }],
      [{ op: "set_max_stay", maxStay: null }],
    );
    expect(p.changes).toEqual([{ ratePlanId: "p", date: "2027-01-01", values: { maxStay: 0 } }]);
    expect(p.inverse).toEqual([{ ratePlanId: "p", date: "2027-01-01", values: { maxStay: 7 } }]);
  });

  it("undoes a first maximum stay: the night has none again", () => {
    const p = plan([{ rate: 1 }], [{ op: "set_max_stay", maxStay: 14 }]);
    expect(p.inverse).toEqual([{ ratePlanId: "p", date: "2027-01-01", values: { maxStay: 0 } }]);
  });
});
