import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  cleanSteps,
  howFar,
  leftToDo,
  mayDecline,
  planTurnovers,
  reconcileTasks,
  runningOut,
  taskKey,
  transitionTask,
} from "./turnover.js";
import { dueEscalations } from "./routing.js";
import { credentialWindow, maskCredential } from "./access.js";
import {
  cancelBill,
  cancellationFee,
  folioBalance,
  freeUntil,
  invoiceNumber,
  noShowFee,
  parsePolicy,
  planDailyClose,
  touristTax,
} from "./billing.js";
import { autoAssign } from "./assignment.js";
import { checkSellable, directBookingChange, directBookingRevision } from "./staff-booking.js";
import type { ChecklistProgress, ExistingTask, Stay, TaskState } from "./types.js";
import { Id } from "../shared/id.js";
import { LocalDate } from "../shared/local-date.js";
import { localToInstant } from "../shared/zone-time.js";

const day = (n: number) => `2026-10-${String(n).padStart(2, "0")}`;
const arbStay = fc
  .record({
    bookingId: fc.uuid(),
    unitId: fc.constantFrom("u1", "u2", "u3"),
    start: fc.integer({ min: 1, max: 20 }),
    len: fc.integer({ min: 1, max: 6 }),
    status: fc.constantFrom("new", "modified", "cancelled"),
  })
  .map((s) => ({
    bookingId: s.bookingId,
    unitId: s.unitId,
    arrivalDate: day(s.start),
    departureDate: day(s.start + s.len),
    status: s.status,
  }));

describe("turnover planning (OPS-1, OPS-3)", () => {
  it("every active stay ends in a departure or changeover task; same-day iff another stay arrives that day on the unit", () => {
    fc.assert(
      fc.property(fc.array(arbStay, { maxLength: 8 }), (stays) => {
        const tasks = planTurnovers(stays);
        const active = stays.filter((s) => s.status !== "cancelled");
        for (const s of active) {
          const t = tasks.find(
            (x) =>
              x.unitId === s.unitId &&
              x.date === s.departureDate &&
              (x.type === "departure" || x.type === "changeover"),
          );
          expect(t).toBeDefined();
          const arrives = active.some(
            (o) =>
              o.unitId === s.unitId &&
              o.arrivalDate === s.departureDate &&
              o.bookingId !== s.bookingId,
          );
          expect(t!.isSameDay).toBe(arrives);
        }
        expect(new Set(tasks.map(taskKey)).size).toBe(tasks.length);
        expect(planTurnovers(stays)).toEqual(tasks);
      }),
    );
  });
  it("knows a villa and its upstairs are the same rooms, whichever listing sold them", () => {
    const villa = { uses: ["villa", "upstairs", "garden"], fills: ["villa", "upstairs", "garden"] };
    const upstairs = { uses: ["upstairs"], fills: ["upstairs"] };
    const garden = { uses: ["garden"], fills: ["garden"] };
    const stay = (bookingId: string, unitId: string, from: number, to: number): Stay => ({
      bookingId,
      unitId,
      arrivalDate: day(from),
      departureDate: day(to),
      status: "new",
    });
    // the villa leaves on the 6th and upstairs arrives that afternoon
    const tasks = planTurnovers([
      { ...stay("family", "villa-1", 3, 6), ...villa },
      { ...stay("tom", "upstairs-1", 6, 8), ...upstairs, elsewhere: true },
    ]);
    expect(tasks).toMatchObject([
      {
        unitId: "villa-1",
        date: day(6),
        type: "changeover",
        isSameDay: true,
        departingBookingId: "family",
        arrivingBookingId: "tom",
      },
    ]);
    // two parts are not each other's rooms
    expect(
      planTurnovers([
        { ...stay("eva", "garden-1", 3, 6), ...garden },
        { ...stay("tom", "upstairs-1", 6, 8), ...upstairs },
      ]).filter((t) => t.isSameDay),
    ).toEqual([]);
    // a suite made of two of a hotel's ten doubles: which two, nobody knows yet
    expect(
      planTurnovers([
        { ...stay("a", "suite-1", 3, 6), uses: ["suite", "double"], fills: ["suite"] },
        { ...stay("b", "double-7", 6, 8), uses: ["double"], fills: [] },
      ]).filter((t) => t.isSameDay),
    ).toEqual([]);
  });
  it("same-day changeovers get a hard window before check-in and mid-stay cleans follow the cadence", () => {
    const stays: Stay[] = [
      {
        bookingId: "a",
        unitId: "u",
        arrivalDate: "2026-10-01",
        departureDate: "2026-10-04",
        status: "new",
      },
      {
        bookingId: "b",
        unitId: "u",
        arrivalDate: "2026-10-04",
        departureDate: "2026-10-12",
        status: "new",
      },
    ];
    const tasks = planTurnovers(stays, {
      midStayCadenceNights: 3,
      checkInTime: "15:00",
      travelMinutes: 30,
    });
    const change = tasks.find((t) => t.type === "changeover")!;
    expect(change).toMatchObject({
      date: "2026-10-04",
      isSameDay: true,
      windowFrom: "10:00",
      windowTo: "14:30",
      departingBookingId: "a",
      arrivingBookingId: "b",
    });
    expect(tasks.filter((t) => t.type === "mid_stay").map((t) => t.date)).toEqual([
      "2026-10-07",
      "2026-10-10",
    ]);
  });
  it("plans no clean on the eve of a departure, but every day where that is the custom", () => {
    const stay = (nights: number): Stay[] => [
      {
        bookingId: "a",
        unitId: "u",
        arrivalDate: "2026-10-01",
        departureDate: LocalDate.parse("2026-10-01").plusDays(nights).toString(),
        status: "new",
      },
    ];
    const during = (nights: number, every: number) =>
      planTurnovers(stay(nights), { midStayCadenceNights: every })
        .filter((t) => t.type === "mid_stay")
        .map((t) => t.date.slice(-2));
    expect(during(7, 7)).toEqual([]);
    expect(during(8, 7)).toEqual([]);
    expect(during(9, 7)).toEqual(["08"]);
    expect(during(3, 1)).toEqual(["02", "03"]);
  });
  it("cleans after an owner's own stay too, and before it (OPS-1)", () => {
    const stays: Stay[] = [
      { bookingId: "a", arrivalDate: "2026-10-01", departureDate: "2026-10-04" },
      { bookingId: null, arrivalDate: "2026-10-04", departureDate: "2026-10-30" },
      { bookingId: "b", arrivalDate: "2026-10-30", departureDate: "2026-10-31" },
    ].map((s) => ({ ...s, unitId: "u", status: "new" as const }));
    expect(
      planTurnovers(stays, { midStayCadenceNights: 7 }).map((t) => [
        t.date.slice(-2),
        t.type,
        t.departingBookingId,
        t.arrivingBookingId,
      ]),
    ).toEqual([
      ["04", "changeover", "a", null],
      ["30", "changeover", null, "b"],
      ["31", "departure", "b", null],
    ]);
  });
  it("leaves out a clean somebody said is not needed, until another guest leaves (OPS-12)", () => {
    const stay = (bookingId: string): Stay[] => [
      {
        bookingId,
        unitId: "u",
        arrivalDate: "2026-10-01",
        departureDate: "2026-10-04",
        status: "new",
      },
    ];
    const skipped: ExistingTask[] = planTurnovers(stay("a")).map((t) => ({
      ...t,
      id: "1",
      state: "cancelled",
      assigneeId: null,
      skipped: true,
    }));
    expect(reconcileTasks(skipped, planTurnovers(stay("a"))).create).toEqual([]);
    expect(reconcileTasks(skipped, planTurnovers(stay("b"))).create).toHaveLength(1);
  });
  it("re-planning creates, cancels and reports changed windows; finished tasks are untouched", () => {
    const stays: Stay[] = [
      {
        bookingId: "a",
        unitId: "u",
        arrivalDate: "2026-10-01",
        departureDate: "2026-10-04",
        status: "new",
      },
    ];
    const first = planTurnovers(stays).map((t, i) => ({
      ...t,
      id: String(i),
      state: "assigned" as const,
      assigneeId: "c1",
    }));
    const moved = planTurnovers([{ ...stays[0]!, departureDate: "2026-10-06" }]);
    const r = reconcileTasks(first, moved);
    expect(r.create.map((t) => t.date)).toEqual(["2026-10-06"]);
    expect(r.cancel.map((t) => t.date)).toEqual(["2026-10-04"]);
    const done: ExistingTask[] = first.map((t) => ({ ...t, state: "done" }));
    expect(reconcileTasks(done, moved).cancel).toEqual([]);
    const sameDay = planTurnovers([
      ...stays,
      {
        bookingId: "b",
        unitId: "u",
        arrivalDate: "2026-10-04",
        departureDate: "2026-10-05",
        status: "new",
      },
    ]);
    // the clean of the day somebody else arrives now has a deadline, and keeps its person
    const r2 = reconcileTasks(first, sameDay);
    expect(r2.create.map((t) => [t.date, t.type])).toEqual([["2026-10-05", "departure"]]);
    expect(r2.cancel).toEqual([]);
    expect(r2.changed.map((c) => [c.task.id, c.task.assigneeId, c.next.type])).toEqual([
      ["0", "c1", "changeover"],
    ]);
    // a room that was cleaned before the new guest booked it is not cleaned again
    expect(reconcileTasks(done, sameDay).create.map((t) => t.date)).toEqual(["2026-10-05"]);
  });
  it("leaves exactly one clean per departure, whatever happened before (OPS-11)", () => {
    const states = ["planned", "assigned", "accepted", "on_site", "done", "inspected", "cancelled"];
    const dates = ["2026-10-02", "2026-10-04", "2026-10-06"];
    const task = fc.record({
      type: fc.constantFrom("changeover" as const, "departure" as const, "mid_stay" as const),
      date: fc.constantFrom(...dates),
      state: fc.constantFrom(...(states as TaskState[])),
    });
    const stay = fc.record({
      from: fc.integer({ min: 0, max: 8 }),
      nights: fc.integer({ min: 1, max: 5 }),
      cancelled: fc.boolean(),
    });
    const day = (n: number) => LocalDate.parse("2026-10-01").plusDays(n).toString();
    fc.assert(
      fc.property(
        fc.array(task, { maxLength: 8 }),
        fc.array(stay, { maxLength: 4 }),
        (was, now) => {
          const existing: ExistingTask[] = was.map((t, i) => ({
            ...t,
            id: String(i),
            unitId: "u",
            windowFrom: "10:00",
            windowTo: "23:59",
            isSameDay: t.type === "changeover",
            departingBookingId: null,
            arrivingBookingId: null,
            assigneeId: t.state === "planned" || t.state === "cancelled" ? null : "c1",
          }));
          const planned = planTurnovers(
            now.map((s, i) => ({
              bookingId: String(i),
              unitId: "u",
              arrivalDate: day(s.from),
              departureDate: day(s.from + s.nights),
              status: s.cancelled ? ("cancelled" as const) : ("new" as const),
            })),
          );
          const r = reconcileTasks(existing, planned);
          const kept = [...r.unchanged, ...r.changed.map((c) => ({ ...c.task, ...c.next }))];
          const finished = existing.filter((t) => t.state === "done" || t.state === "inspected");
          const open = [...kept, ...r.create].map(taskKey).sort();
          const cleaned = new Set(finished.map(taskKey));
          expect(open).toEqual(
            planned
              .map(taskKey)
              .filter((k) => !cleaned.has(k))
              .sort(),
          );
          // nobody loses a clean that is still to be done
          const kinds = new Map(kept.map((t) => [taskKey(t), t.assigneeId]));
          for (const t of r.cancel)
            if (t.assigneeId && kinds.has(taskKey(t))) expect(kinds.get(taskKey(t))).not.toBeNull();
        },
      ),
    );
  });
  it("brings a clean back that was called off before", () => {
    const planned = planTurnovers([
      {
        bookingId: "a",
        unitId: "u",
        arrivalDate: "2026-10-01",
        departureDate: "2026-10-04",
        status: "new",
      },
    ]);
    const off: ExistingTask[] = planned.map((t) => ({
      ...t,
      id: "t1",
      state: "cancelled",
      assigneeId: null,
    }));
    expect(reconcileTasks(off, planned).create).toEqual(planned);
    // two open tasks for one clean, as an earlier version could leave them: one stays
    const twice: ExistingTask[] = [
      { ...planned[0]!, id: "t2", state: "assigned", assigneeId: "w" },
      { ...planned[0]!, id: "t3", type: "changeover", state: "planned", assigneeId: null },
    ];
    const r = reconcileTasks(twice, planned);
    expect(r.unchanged.map((t) => t.id)).toEqual(["t2"]);
    expect(r.cancel.map((t) => t.id)).toEqual(["t3"]);
  });
  it("a clean gets where its person says it is, by every step in between, and said twice is once", () => {
    expect(cleanSteps("assigned", "done")).toEqual(["accepted", "on_site", "done"]);
    expect(cleanSteps("accepted", "accepted")).toEqual([]);
    expect(cleanSteps("on_site", "accepted")).toEqual([]);
    expect(cleanSteps("inspected", "on_site")).toEqual([]);
    // pressed by mistake
    expect(cleanSteps("done", "on_site")).toEqual(["on_site"]);
    const states = ["assigned", "accepted", "on_site", "done", "inspected"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...states),
        fc.constantFrom("accepted", "on_site", "done"),
        (from, to) => {
          const steps = cleanSteps(from, to)!;
          const last = steps.reduce<TaskState>((at, next) => {
            expect(transitionTask(at, next).ok).toBe(true);
            return next;
          }, from);
          if (steps.length > 0) expect(last).toBe(to);
        },
      ),
    );
    expect((["planned", "cancelled"] as const).map((x) => cleanSteps(x, "done"))).toEqual([
      null,
      null,
    ]);
  });
  it("somebody can say that they cannot until the clean is done or its day is over (CLN-5)", () => {
    const may = (state: TaskState, date = "2026-09-10") =>
      mayDecline({ state, date }, "2026-09-10");
    expect((["assigned", "accepted", "on_site"] as const).map((x) => may(x))).toEqual([
      true,
      true,
      true,
    ]);
    const others = ["planned", "done", "inspected", "cancelled"] as const;
    expect(others.some((x) => may(x))).toBe(false);
    expect(may("accepted", "2026-10-01")).toBe(true);
    expect(may("accepted", "2026-09-09")).toBe(false);
  });

  it("task state machine and checklist enforcement", () => {
    expect(transitionTask("assigned", "accepted").ok).toBe(true);
    expect(transitionTask("planned", "done").ok).toBe(false);
    expect(transitionTask("inspected", "on_site").ok).toBe(false);
    const items = [
      { key: "beds", label: "Beds", requiresPhoto: true },
      { key: "bins", label: "Bins", requiresPhoto: false },
    ];
    const left = (progress: ChecklistProgress[], photographed: string[] = []) =>
      leftToDo(items, progress, photographed).map((it) => it.key);
    const ticked = items.map((it) => ({ key: it.key, done: true }));
    expect(left([])).toEqual(["beds", "bins"]);
    expect(left(ticked)).toEqual(["beds"]);
    expect(left(ticked, ["bins"])).toEqual(["beds"]);
    expect(left(ticked, ["beds"])).toEqual([]);
    // a photo alone does not make the bed
    expect(left(ticked.slice(1), ["beds"])).toEqual(["beds"]);
    // a page that was open since before photos were kept only says that it took one
    expect(left([{ key: "beds", done: true, photoRef: "data:image/jpeg" }, ticked[1]!])).toEqual(
      [],
    );
  });
});

it("what is running out is read from the ticks beside the list (OPS-20)", () => {
  const ticks = [
    { key: "beds", done: true },
    { key: "restock:Toilet paper", done: true },
    { key: "restock:Coffee", done: false },
    { key: "restock:Soap: hand and body", done: true },
  ];
  expect(runningOut(ticks)).toEqual(["Toilet paper", "Soap: hand and body"]);
  expect(runningOut([])).toEqual([]);
  // and does not count as a part of the list
  const items = ["beds", "bins", "windows"].map((key) => ({
    key,
    label: key,
    requiresPhoto: false,
  }));
  expect(howFar(items, ticks)).toEqual({ done: 1, total: 3 });
  expect(howFar([], ticks)).toEqual({ done: 0, total: 0 });
});

describe("escalation (OPS-4)", () => {
  it("escalates unassigned same-day changeovers by time left", () => {
    const base: ExistingTask & { timezone: string } = {
      id: "t",
      unitId: "u",
      date: "2026-10-04",
      type: "changeover",
      windowFrom: "10:00",
      windowTo: "14:30",
      isSameDay: true,
      departingBookingId: "a",
      arrivingBookingId: "b",
      state: "planned",
      assigneeId: null,
      timezone: "Europe/Lisbon",
    };
    const deadline = localToInstant("2026-10-04", "14:30", "Europe/Lisbon");
    expect(new Date(deadline).toISOString()).toBe("2026-10-04T13:30:00.000Z");
    expect(dueEscalations([base], new Date(deadline - 7 * 3_600_000).toISOString())).toEqual([]);
    expect(dueEscalations([base], new Date(deadline - 5 * 3_600_000).toISOString())[0]?.level).toBe(
      "coordinator",
    );
    expect(dueEscalations([base], new Date(deadline - 2 * 3_600_000).toISOString())[0]?.level).toBe(
      "property_manager",
    );
    // still said in the evening, no longer when the guest has slept there
    expect(dueEscalations([base], "2026-10-04T21:00:00Z")[0]?.minutesLeft).toBeLessThan(0);
    expect(dueEscalations([base], "2026-10-05T07:00:00Z")).toEqual([]);
    expect(
      dueEscalations([{ ...base, assigneeId: "c" }], new Date(deadline - 3_600_000).toISOString()),
    ).toEqual([]);
    expect(
      dueEscalations([{ ...base, isSameDay: false }], new Date(deadline - 3_600_000).toISOString()),
    ).toEqual([]);
  });
});

describe("door codes", () => {
  it("open an hour before the stay in the place's zone, and an hour after it", () => {
    const w = credentialWindow({
      arrivalDate: "2026-10-04",
      departureDate: "2026-10-06",
      timezone: "Europe/Lisbon",
    });
    expect(w).toEqual({
      validFrom: "2026-10-04T13:00:00.000Z",
      validTo: "2026-10-06T10:00:00.000Z",
    });
  });
  it("are told apart by their end, and never by half of a short one", () => {
    expect(["4711", "739154", "73915482", "7"].map(maskCredential)).toEqual([
      "•••1",
      "•••••4",
      "••••••82",
      "••",
    ]);
  });
});

describe("folios, tax, deposits, daily close (spec 08 §8.9)", () => {
  it("tourist tax honours exemptions and caps; balance sums charges minus captured payments", () => {
    const tax = touristTax(
      { perPersonPerNightMinor: 200, exemptUnderAge: 13, maxNights: 7 },
      { arrivalDate: "2026-10-01", departureDate: "2026-10-11", guestAges: [40, 38, 10, null] },
    );
    expect(tax).toEqual({ amountMinor: 200 * 7 * 3, nightsCharged: 7, personsCharged: 3 });
    const lines = [
      {
        id: Id.next(),
        kind: "room" as const,
        description: "n",
        date: "2026-10-01",
        amountMinor: 10000,
      },
      {
        id: Id.next(),
        kind: "tourist_tax" as const,
        description: "t",
        date: "2026-10-01",
        amountMinor: 400,
      },
    ];
    const payments = [
      {
        id: Id.next(),
        method: "card" as const,
        amountMinor: 5000,
        receivedAt: "x",
        state: "captured" as const,
      },
      {
        id: Id.next(),
        method: "card" as const,
        amountMinor: -1000,
        receivedAt: "x",
        state: "refunded" as const,
      },
    ];
    expect(folioBalance(lines, payments)).toEqual({
      chargesMinor: 10400,
      paidMinor: 4000,
      balanceMinor: 6400,
    });
    // on its way it counts as gone; what the processor refused is still here
    const back = (state: "refunding" | "failed") => [
      ...payments,
      { ...payments[1]!, id: Id.next(), amountMinor: -500, state },
    ];
    expect(folioBalance(lines, back("refunding")).paidMinor).toBe(3500);
    expect(folioBalance(lines, back("failed")).paidMinor).toBe(4000);
  });
  it("cancellation fees and invoice numbers", () => {
    const stay = { arrivalDate: "2026-10-10", totalMinor: 30000, firstNightMinor: 10000 };
    expect(
      cancellationFee(
        { type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 50 },
        stay,
        "2026-10-01",
      ),
    ).toBe(0);
    expect(
      cancellationFee(
        { type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 50 },
        stay,
        "2026-10-09",
      ),
    ).toBe(15000);
    expect(cancellationFee({ type: "non_refundable" }, stay, "2026-09-01")).toBe(30000);
    expect(cancellationFee({ type: "first_night" }, stay, "2026-09-01")).toBe(10000);
    expect(invoiceNumber("ALF", 2026, 7)).toBe("ALF-2026-000007");
  });
  it("cancelling is free until the last day it says, and that day is one on which one can cancel", () => {
    const flexible = (freeUntilDaysBefore: number) =>
      ({ type: "flexible", freeUntilDaysBefore, lateFeePercent: 50 }) as const;
    const stay = { arrivalDate: "2026-10-10", totalMinor: 30_000, firstNightMinor: 10_000 };
    expect(freeUntil(flexible(3), stay.arrivalDate)).toBe("2026-10-07");
    // nobody cancels on the day of arrival any more
    expect(freeUntil(flexible(0), stay.arrivalDate)).toBe("2026-10-09");
    expect(freeUntil({ type: "first_night" }, stay.arrivalDate)).toBeNull();
    expect(freeUntil({ type: "non_refundable" }, stay.arrivalDate)).toBeNull();
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 365 }), (days) => {
        const last = LocalDate.parse(freeUntil(flexible(days), stay.arrivalDate)!);
        const on = (d: LocalDate) => cancellationFee(flexible(days), stay, d.toString());
        return on(last) === 0 && on(last.plusDays(1)) === 15_000;
      }),
    );
  });
  it("reads a policy as it was kept, and takes a shape nobody knows for the usual one", () => {
    const usual = { type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 100 };
    for (const raw of [null, undefined, {}, { type: "flexible" }, { type: "moderate" }])
      expect(parsePolicy(raw)).toEqual(usual);
    expect(parsePolicy({ type: "first_night", freeUntilDaysBefore: 9 })).toEqual({
      type: "first_night",
    });
    expect(parsePolicy({ freeUntilDaysBefore: 0, lateFeePercent: 0 })).toEqual({
      type: "flexible",
      freeUntilDaysBefore: 0,
      lateFeePercent: 0,
    });
  });
  it("a guest who never came owes what the policy says once the arrival has passed", () => {
    const room = { arrivalDate: "2026-10-10", nightsMinor: [10_000, 12_000, 8_000] };
    expect(noShowFee({ type: "first_night" }, room)).toMatchObject({
      feeMinor: 10_000,
      notChargedMinor: 20_000,
    });
    expect(noShowFee({ type: "non_refundable" }, room)).toMatchObject({
      feeMinor: 30_000,
      notChargedMinor: 0,
    });
    // free until the day itself is still not free for somebody who never cancelled
    expect(
      noShowFee({ type: "flexible", freeUntilDaysBefore: 0, lateFeePercent: 50 }, room),
    ).toMatchObject({ feeMinor: 15_000, notChargedMinor: 15_000 });
    // a percentage over a hundred never charges more than the nights
    expect(
      noShowFee({ type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 150 }, room),
    ).toEqual({ feeMinor: 30_000, notChargedMinor: 0, goneMinor: 0 });
    // €40 were taken off the price before: the policy's half is half of what was left to pay
    expect(
      noShowFee({ type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 50 }, room, {
        chargedMinor: 0,
        reducedMinor: 4_000,
      }),
    ).toEqual({ feeMinor: 13_000, notChargedMinor: 13_000, goneMinor: 4_000 });
  });

  describe("what a cancellation leaves owed", () => {
    const bill = {
      arrivalDate: "2026-10-10",
      nightsMinor: 30_000,
      firstNightMinor: 10_000,
      sleptMinor: 0,
      chargedMinor: 0,
      reducedMinor: 0,
    };
    const half = { type: "flexible", freeUntilDaysBefore: 3, lateFeePercent: 50 } as const;

    it("a reduction goes with the nights it was for", () => {
      // cancelled in time: nothing is owed, and nobody is owed the reduction on top
      expect(cancelBill(half, { ...bill, reducedMinor: 4_000 }, "2026-10-01")).toEqual({
        feeMinor: 0,
        usedMinor: 0,
        goneMinor: 4_000,
      });
      // too late: half of what the guest was still to pay
      expect(cancelBill(half, { ...bill, reducedMinor: 4_000 }, "2026-10-09")).toEqual({
        feeMinor: 13_000,
        usedMinor: 0,
        goneMinor: 4_000,
      });
    });

    it("a reduction counts first against what was used", () => {
      // two nights slept, €40 off for a cold shower: that stays off what they slept
      expect(
        cancelBill(half, { ...bill, sleptMinor: 20_000, reducedMinor: 4_000 }, "2026-10-12"),
      ).toEqual({ feeMinor: 5_000, usedMinor: 16_000, goneMinor: 0 });
      // €30 for the airport run, €40 off: €10 of it was for the nights
      expect(
        cancelBill(half, { ...bill, chargedMinor: 3_000, reducedMinor: 4_000 }, "2026-10-01"),
      ).toEqual({ feeMinor: 0, usedMinor: 0, goneMinor: 1_000 });
    });

    it("a night already slept is not charged a second time as a fee", () => {
      const midway = { ...bill, sleptMinor: 20_000 };
      expect(cancelBill({ type: "non_refundable" }, midway, "2026-10-12").feeMinor).toBe(10_000);
      expect(cancelBill({ type: "first_night" }, midway, "2026-10-12").feeMinor).toBe(0);
    });

    it("never costs more than the stay did, nor less than nothing", () => {
      const minor = fc.integer({ min: 0, max: 1_000_000 });
      fc.assert(
        fc.property(
          fc.record({
            nights: fc.array(minor, { minLength: 1, maxLength: 7 }),
            slept: fc.nat(7),
            chargedMinor: minor,
            reducedMinor: minor,
          }),
          fc.constantFrom(
            { type: "non_refundable" } as const,
            { type: "first_night" } as const,
            half,
            { type: "flexible", freeUntilDaysBefore: 0, lateFeePercent: 150 } as const,
          ),
          fc.integer({ min: 1, max: 20 }),
          ({ nights, slept, chargedMinor, reducedMinor }, policy, on) => {
            const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
            const nightsMinor = sum(nights);
            const r = cancelBill(
              policy,
              {
                arrivalDate: "2026-10-10",
                nightsMinor,
                firstNightMinor: nights[0]!,
                sleptMinor: sum(nights.slice(0, slept)),
                chargedMinor,
                reducedMinor,
              },
              day(on),
            );
            const owed = r.usedMinor + r.feeMinor;
            expect(r.feeMinor).toBeGreaterThanOrEqual(0);
            expect(r.usedMinor).toBeGreaterThanOrEqual(0);
            expect(owed).toBeLessThanOrEqual(
              Math.max(0, nightsMinor + chargedMinor - reducedMinor),
            );
            // what is on the bill afterwards adds up to exactly that
            expect(
              sum(nights.slice(0, slept)) + chargedMinor - reducedMinor + r.goneMinor + r.feeMinor,
            ).toBe(owed);
          },
        ),
      );
    });
  });
  it("daily close posts each night once and flags unbalanced departed folios", () => {
    const nights = [
      {
        bookingRoomId: "r1",
        bookingId: "b1",
        date: "2026-10-04",
        amountMinor: 100,
        description: "Room",
      },
      {
        bookingRoomId: "r2",
        bookingId: "b2",
        date: "2026-10-04",
        amountMinor: 200,
        description: "Room",
      },
      {
        bookingRoomId: "r3",
        bookingId: "b3",
        date: "2026-10-05",
        amountMinor: 300,
        description: "Room",
      },
    ];
    const first = planDailyClose({
      businessDate: "2026-10-04",
      nights,
      existingPostingKeys: new Set(),
      departedUnbalanced: [
        { bookingId: "b0", balanceMinor: 0 },
        { bookingId: "b9", balanceMinor: 50 },
      ],
    });
    expect(first.postings.map((p) => p.line.postingKey)).toEqual([
      "room:r1:2026-10-04",
      "room:r2:2026-10-04",
    ]);
    expect(first.flags).toEqual([{ bookingId: "b9", balanceMinor: 50 }]);
    const again = planDailyClose({
      businessDate: "2026-10-04",
      nights,
      existingPostingKeys: new Set(first.postings.map((p) => p.line.postingKey!)),
      departedUnbalanced: [],
    });
    expect(again.postings).toEqual([]);
  });
});

describe("auto-assignment (spec 08 §8.4)", () => {
  it("keeps an already assigned free unit, prefers tight gaps, warns on mismatches, skips out-of-order units", () => {
    const units = [
      {
        id: "A",
        roomTypeId: "rt",
        attributes: { pets: true },
        status: "clean",
        busy: [{ from: "2026-10-01", to: "2026-10-03", bookingId: "x" }],
      },
      { id: "B", roomTypeId: "rt", attributes: { pets: false }, status: "clean", busy: [] },
      { id: "C", roomTypeId: "rt", attributes: { pets: true }, status: "out_of_order", busy: [] },
    ];
    const r = autoAssign(
      [
        {
          bookingId: "b1",
          bookingRoomId: "r1",
          roomTypeId: "rt",
          checkinDate: "2026-10-03",
          checkoutDate: "2026-10-05",
          wants: { pets: true },
        },
      ],
      units,
    );
    expect(r[0]).toEqual({ bookingRoomId: "r1", unitId: "A", warnings: [] });
    const r2 = autoAssign(
      [
        {
          bookingId: "b2",
          bookingRoomId: "r2",
          roomTypeId: "rt",
          checkinDate: "2026-10-02",
          checkoutDate: "2026-10-04",
          wants: { pets: true },
          currentUnitId: "A",
        },
      ],
      units,
    );
    expect(r2[0]?.unitId).toBe("B");
    expect(r2[0]?.warnings).toContain("moved from the previously assigned unit");
    expect(r2[0]?.warnings).toContain("unit lacks pets=true");
    const r3 = autoAssign(
      [
        {
          bookingId: "b3",
          bookingRoomId: "r3",
          roomTypeId: "rt",
          checkinDate: "2026-10-01",
          checkoutDate: "2026-10-02",
        },
        {
          bookingId: "b4",
          bookingRoomId: "r4",
          roomTypeId: "rt",
          checkinDate: "2026-10-01",
          checkoutDate: "2026-10-02",
        },
      ],
      units,
    );
    expect(r3.map((x) => x.unitId)).toEqual(["B", null]);
  });
});

describe("staff booking on the single creation path (spec 08 §8.11, BE-2)", () => {
  const cells = (
    over: Partial<
      Record<
        string,
        Partial<{
          rate: number;
          stopSell: boolean;
          closedToArrival: boolean;
          closedToDeparture: boolean;
          minStay: number;
          maxStay: number;
        }>
      >
    > = {},
  ) =>
    Array.from({ length: 10 }, (_, i) => ({
      ratePlanId: "rp",
      date: day(i + 1),
      values: { rate: 10000, minStay: 1, ...over[day(i + 1)] },
    }));
  const avail = new Map(Array.from({ length: 10 }, (_, i) => [day(i + 1), 1]));
  it("prices from nightly rates and refuses restricted stays with reasons", () => {
    const ok = checkSellable({
      arrivalDate: day(2),
      departureDate: day(5),
      rateCells: cells(),
      availability: avail,
    });
    expect(ok).toMatchObject({ ok: true, totalMinor: 30000 });
    expect(
      checkSellable({
        arrivalDate: day(2),
        departureDate: day(5),
        rateCells: cells({ [day(3)]: { stopSell: true } }),
        availability: avail,
      }).reasons,
    ).toEqual([`stop sell on ${day(3)}`]);
    expect(
      checkSellable({
        arrivalDate: day(2),
        departureDate: day(3),
        rateCells: cells({ [day(2)]: { minStay: 2 } }),
        availability: avail,
      }).reasons,
    ).toEqual(["minimum stay 2 nights"]);
    expect(
      checkSellable({
        arrivalDate: day(2),
        departureDate: day(4),
        rateCells: cells({ [day(2)]: { closedToArrival: true } }),
        availability: avail,
      }).reasons,
    ).toContain(`closed to arrival on ${day(2)}`);
    expect(
      checkSellable({
        arrivalDate: day(2),
        departureDate: day(4),
        rateCells: cells(),
        availability: new Map([...avail, [day(3), 0]]),
      }).reasons,
    ).toEqual([`no availability on ${day(3)}`]);
  });
  it("never sells a stay that violates a restriction or an unavailable night (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 4 }),
        fc.array(
          fc.record({
            d: fc.integer({ min: 1, max: 10 }),
            stop: fc.boolean(),
            av: fc.integer({ min: 0, max: 2 }),
            min: fc.integer({ min: 1, max: 4 }),
          }),
          { maxLength: 10 },
        ),
        (start, len, mods) => {
          const over: Record<string, Partial<{ stopSell: boolean; minStay: number }>> = {};
          const av = new Map(avail);
          for (const m of mods) {
            over[day(m.d)] = { stopSell: m.stop, minStay: m.min };
            av.set(day(m.d), m.av);
          }
          const arrival = day(start);
          const departure = day(Math.min(start + len, 11));
          const r = checkSellable({
            arrivalDate: arrival,
            departureDate: departure,
            rateCells: cells(over),
            availability: av,
          });
          if (r.ok) {
            for (let i = start; i < Math.min(start + len, 11); i++) {
              expect(over[day(i)]?.stopSell ?? false).toBe(false);
              expect(av.get(day(i))).toBeGreaterThan(0);
            }
            expect(over[arrival]?.minStay ?? 1).toBeLessThanOrEqual(
              Math.min(start + len, 11) - start,
            );
          }
        },
      ),
    );
  });
  it("produces a revision that the normal apply path understands, and later changes keep the booking id", () => {
    const check = checkSellable({
      arrivalDate: day(2),
      departureDate: day(4),
      rateCells: cells(),
      availability: avail,
    });
    const r = directBookingRevision(
      {
        bookingId: "abc12345",
        propertyId: "p",
        roomTypeId: "rt",
        ratePlanId: "rp",
        arrivalDate: day(2),
        departureDate: day(4),
        currency: "EUR",
        occupancy: { adults: 2, children: 0, infants: 0 },
        customer: { name: "Ana", surname: "Silva" },
        source: "staff",
        nowIso: "2026-09-02T10:00:00Z",
      },
      check,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      bookingId: "staff:abc12345",
      systemId: "staff:abc12345:1",
      amount: 20000,
      otaName: "staff",
      rooms: [{ roomTypeId: "rt", days: { [day(2)]: 10000, [day(3)]: 10000 } }],
    });
    const cancel = directBookingChange(r.value, {
      status: "cancelled",
      nowIso: "2026-09-03T10:00:00Z",
      sequence: 2,
    });
    expect(cancel).toMatchObject({
      bookingId: "staff:abc12345",
      systemId: "staff:abc12345:2",
      status: "cancelled",
      amount: 0,
    });
    // every room of a party goes with the booking, and stays on it
    const party = { ...r.value, rooms: [...r.value.rooms, ...r.value.rooms] };
    const none = directBookingChange(party, {
      status: "cancelled",
      nowIso: "2026-09-03T10:00:00Z",
      sequence: 2,
    });
    expect(none.rooms.map((x) => x.days)).toEqual([{}, {}]);
    expect(
      directBookingRevision(
        {
          bookingId: "x",
          propertyId: "p",
          roomTypeId: "rt",
          ratePlanId: "rp",
          arrivalDate: day(2),
          departureDate: day(4),
          currency: "EUR",
          occupancy: { adults: 1, children: 0, infants: 0 },
          customer: { name: "", surname: "S" },
          source: "staff",
          nowIso: "x",
        },
        check,
      ).ok,
    ).toBe(false);
  });
});
