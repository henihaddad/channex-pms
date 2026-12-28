import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { DateRange } from "../shared/date-range.js";
import { LocalDate } from "../shared/local-date.js";
import {
  billsOwner,
  changeRepair,
  nextEmptyDays,
  REPAIR_STEPS,
  repairStep,
  type Repair,
  type RepairState,
} from "./maintenance.js";

const reported: Repair = {
  state: "open",
  assigneeId: null,
  vendor: null,
  costMinor: null,
  rebillToOwner: false,
};

describe("a repair (spec 08 §8.8)", () => {
  it("is with somebody as soon as it is given to one, and with nobody once it is taken back", () => {
    const given = changeRepair(reported, { assigneeId: "joao" });
    expect(given.state).toBe("assigned");
    expect(changeRepair(given, { assigneeId: null }).state).toBe("open");
    // a company that comes is somebody too
    expect(changeRepair(given, { assigneeId: null, vendor: "Silva Lda" }).state).toBe("assigned");
  });

  it("stays in progress or done when only who has it changes", () => {
    const started = changeRepair(reported, { step: "in_progress" });
    expect(changeRepair(started, { assigneeId: "joao" }).state).toBe("in_progress");
    const done = changeRepair(started, { step: "closed", costMinor: 8500 });
    expect(changeRepair(done, { assigneeId: null })).toMatchObject({
      state: "closed",
      costMinor: 8500,
    });
  });

  it("goes to the owner once it is done, cost something, and is theirs to pay", () => {
    const done = changeRepair(reported, { step: "closed", costMinor: 8500, rebillToOwner: true });
    expect(billsOwner(done)).toBe(true);
    expect(billsOwner({ ...done, state: "in_progress" })).toBe(false);
    expect(billsOwner({ ...done, rebillToOwner: false })).toBe(false);
    expect(billsOwner({ ...done, costMinor: 0 })).toBe(false);
    expect(billsOwner({ ...done, costMinor: null })).toBe(false);
  });

  const repair = fc.record<Repair>({
    state: fc.constantFrom<RepairState>("open", "assigned", "in_progress", "closed"),
    assigneeId: fc.option(fc.constantFrom("joao", "ines")),
    vendor: fc.option(fc.constant("Silva Lda")),
    costMinor: fc.option(fc.nat()),
    rebillToOwner: fc.boolean(),
  });
  it("keeps what a change does not name, and never says that nobody has it when somebody does", () => {
    fc.assert(
      fc.property(repair, fc.constantFrom(...REPAIR_STEPS), (r, step) => {
        const next = changeRepair(r, { step });
        expect(next).toEqual({ ...r, state: next.state });
        expect(repairStep(next.state)).toBe(step);
        if (step === "todo")
          expect(next.state === "open").toBe(next.assigneeId === null && next.vendor === null);
      }),
    );
  });
});

describe("when a home is empty", () => {
  const today = LocalDate.parse("2027-01-10");
  const empty = (...stays: Array<[string, string]>) => {
    const d = nextEmptyDays(
      stays.map(([a, b]) => DateRange.parse(a, b)),
      today,
    );
    return [d.from.toString(), d.to?.toString() ?? null];
  };

  it("is until the next guests come, or from the day the last ones leave", () => {
    expect(empty()).toEqual(["2027-01-10", null]);
    expect(empty(["2027-01-14", "2027-01-16"])).toEqual(["2027-01-10", "2027-01-14"]);
    expect(empty(["2027-01-08", "2027-01-12"], ["2027-01-15", "2027-01-20"])).toEqual([
      "2027-01-12",
      "2027-01-15",
    ]);
    // one leaves in the morning and the next come in the afternoon: no day for a repair
    expect(empty(["2027-01-12", "2027-01-15"], ["2027-01-10", "2027-01-12"])).toEqual([
      "2027-01-15",
      null,
    ]);
  });

  it("is never on a day that belongs to a stay, whatever the order they come in", () => {
    const stay = fc
      .tuple(fc.integer({ min: -10, max: 40 }), fc.integer({ min: 1, max: 9 }))
      .map(([from, nights]) => DateRange.of(today.plusDays(from), today.plusDays(from + nights)));
    fc.assert(
      fc.property(fc.array(stay, { maxLength: 12 }), (stays) => {
        const { from, to } = nextEmptyDays(stays, today);
        expect(from.isBefore(today)).toBe(false);
        // nobody is there from the first of these days to the last, and somebody was the night before
        const last = to ?? from.plusDays(60);
        for (let d = from; d.isBefore(last); d = d.plusDays(1))
          expect(stays.some((s) => s.contains(d))).toBe(false);
        if (to) expect(stays.some((s) => s.contains(to))).toBe(true);
        for (let d = today; d.isBefore(from); d = d.plusDays(1))
          expect(stays.some((s) => s.contains(d))).toBe(true);
      }),
    );
  });
});
