import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { byText } from "../shared/order.js";
import {
  disagreement,
  NO_RESTRICTION,
  RESTRICTION_FIELDS,
  stated,
  type RestrictionValues,
} from "./ari.js";
import { planBulkUpdate, type BulkOp } from "./bulk.js";

const nights = fc.integer({ min: 1, max: 30 });
/** What a night holds here: any of the fields, none of them has to be there. */
const night: fc.Arbitrary<RestrictionValues> = fc.record(
  {
    rate: fc.integer({ min: 1, max: 500_000 }),
    minStay: nights,
    maxStay: fc.integer({ min: 0, max: 60 }),
    closedToArrival: fc.boolean(),
    closedToDeparture: fc.boolean(),
    stopSell: fc.boolean(),
  },
  { requiredKeys: [] },
);

/**
 * What the channel answers about a night once it was sent these values: every field, and the minimum
 * stay as two (`fixtures/recorded/get_restrictions_200.json`).
 */
function kept(sent: RestrictionValues): RestrictionValues {
  const { minStay, ...rest } = stated(sent);
  return {
    maxStay: 0,
    closedToArrival: false,
    closedToDeparture: false,
    stopSell: false,
    ...rest,
    minStay: minStay ?? 1,
    minStayArrival: minStay ?? 1,
    minStayThrough: minStay ?? 1,
  };
}

describe("a restriction that is taken away (spec 06 §6.4)", () => {
  it("is said, because a channel keeps what it is not told about and refuses null", () => {
    expect(stated({ maxStay: null, minStay: null, rate: 9000 })).toEqual({
      maxStay: 0,
      minStay: 1,
      rate: 9000,
    });
    // a price that was not there has nothing to go back to
    expect(stated({ rate: null, closedToArrival: null })).toEqual({ closedToArrival: false });
  });

  const clear: BulkOp[] = [{ op: "set_max_stay", maxStay: null }];
  const plan = (before: RestrictionValues, ops: BulkOp[]) =>
    planBulkUpdate(
      {
        dateFrom: "2026-12-28",
        dateTo: "2026-12-28",
        ratePlanIds: ["rp"],
        ops,
        horizonEnd: "2027-12-28",
      },
      new Map([["rp|2026-12-28", before]]),
    );

  it("clears a maximum stay on the nights that have one, and undoes it", () => {
    const changed = plan({ rate: 9000, maxStay: 14 }, clear);
    expect(changed.changes.map((c) => c.values)).toEqual([{ maxStay: 0 }]);
    expect(changed.inverse.map((c) => c.values)).toEqual([{ maxStay: 14 }]);
    expect(plan({ rate: 9000 }, clear).cellCount).toBe(0);
    // and undoing the first maximum a night ever had leaves it without one
    expect(plan({ rate: 9000 }, [{ op: "set_max_stay", maxStay: 7 }]).inverse[0]?.values).toEqual({
      maxStay: 0,
    });
  });

  it("whatever was changed, undoing it says what the night said before", () => {
    const op: fc.Arbitrary<BulkOp> = fc.oneof(
      fc.record({
        op: fc.constant("set_max_stay" as const),
        maxStay: fc.option(nights),
      }),
      fc.record({ op: fc.constant("set_min_stay" as const), minStay: fc.option(nights) }),
      fc.record({ op: fc.constant("set_cta" as const), closed: fc.boolean() }),
      fc.record({ op: fc.constant("set_ctd" as const), closed: fc.boolean() }),
      fc.record({ op: fc.constant("stop_sell" as const), stop: fc.boolean() }),
    );
    let changed = 0;
    fc.assert(
      fc.property(night, fc.array(op, { minLength: 1, maxLength: 4 }), (before, ops) => {
        const p = plan(before, ops);
        if (p.cellCount === 0) return;
        changed += 1;
        const after = { ...before, ...p.changes[0]!.values };
        expect(disagreement(after, kept(before))).not.toEqual([]);
        expect(disagreement({ ...after, ...p.inverse[0]!.values }, kept(before))).toEqual([]);
      }),
      { numRuns: 500 },
    );
    expect(changed).toBeGreaterThan(200);
  });

  it("knows for every field but the price what restricts nothing", () => {
    expect(Object.keys(NO_RESTRICTION).sort(byText)).toEqual(
      RESTRICTION_FIELDS.filter((f) => f !== "rate" && f !== "rates").sort(byText),
    );
  });
});

describe("comparing a night with the channel's copy (spec 05 §5.4.6)", () => {
  it("agrees with what the channel answers to what it was sent, whatever that was", () => {
    fc.assert(
      fc.property(night, (ours) => {
        expect(disagreement(ours, kept(ours))).toEqual([]);
      }),
    );
  });

  it("names the field that somebody changed on the other side, if we hold it", () => {
    const named = new Map<string, number>();
    fc.assert(
      fc.property(night, fc.constantFrom(...RESTRICTION_FIELDS), (ours, field) => {
        if (field === "rates") return;
        const theirs = kept(ours);
        const was = theirs[field];
        const changed = {
          ...theirs,
          [field]: typeof was === "boolean" ? !was : Number(was ?? 0) + 1,
        };
        const said = disagreement(ours, changed);
        // both sides of the minimum stay come from our one
        const held = field.startsWith("minStay") ? ours.minStay : ours[field];
        if (field === "minStay" || held === undefined) expect(said).toEqual([]);
        else {
          expect(said).toEqual([field]);
          named.set(field, (named.get(field) ?? 0) + 1);
        }
      }),
      { numRuns: 800 },
    );
    expect([...named.keys()].sort(byText)).toEqual([
      "closedToArrival",
      "closedToDeparture",
      "maxStay",
      "minStayArrival",
      "minStayThrough",
      "rate",
      "stopSell",
    ]);
  });

  it("a night the channel does not have differs, and prices per guest are not compared", () => {
    expect(disagreement({ rate: 9000 }, {})).toEqual(["rate"]);
    expect(disagreement({ stopSell: true, maxStay: 7 }, {})).toEqual(["maxStay", "stopSell"]);
    expect(disagreement({ rate: 9000, rates: { 1: 8000 } }, { rate: 8000 })).toEqual([]);
  });

  it("a notice of changes says nothing about the fields it leaves out", () => {
    const ours = { rate: 9000, minStay: 3, stopSell: true };
    expect(disagreement(ours, { stopSell: true }, "no_change")).toEqual([]);
    expect(disagreement(ours, { stopSell: false }, "no_change")).toEqual(["stopSell"]);
    expect(disagreement(ours, { minStayArrival: 1 }, "no_change")).toEqual(["minStayArrival"]);
    expect(disagreement({ rate: 9000 }, { rate: 9100 }, "no_change")).toEqual(["rate"]);
  });

  it("knows for every field but the price what restricts nothing", () => {
    expect(Object.keys(NO_RESTRICTION).sort(byText)).toEqual(
      RESTRICTION_FIELDS.filter((f) => f !== "rate" && f !== "rates").sort(byText),
    );
  });
});
