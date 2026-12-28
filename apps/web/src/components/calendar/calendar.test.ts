import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addDays,
  covers,
  mondayIndex,
  type GridProperty,
  type GridRoomType,
  type Stay,
} from "@/components/calendar-shared";
import { draggedDates, evaluateDrop } from "./drop";
import { asItIsNow, gapFix, gapsOf, roomPlanOf } from "./model";
import { weekPiece, weeksOf } from "./month-weeks";
import { buildRows, staysOnRow } from "./rows";
import { barSpan } from "./stay-bar";
import type { StayDrag } from "./use-stay-drag";

const say = (key: string, vars?: Record<string, string | number>): string =>
  vars ? `${key} ${JSON.stringify(vars)}` : key;

const roomType = (id: string, rooms: string[], over: Partial<GridRoomType> = {}): GridRoomType => ({
  id,
  title: id,
  countOfRooms: rooms.length,
  isSystemManaged: false,
  units: rooms.map((r) => ({ id: r, name: r.toUpperCase(), floor: null, status: "clean" })),
  cells: [],
  ratePlans: [
    {
      id: `${id}-plan`,
      title: "Standard",
      parentRatePlanId: null,
      smart: "off",
      tips: [],
      cells: [],
    },
  ],
  ...over,
});
const property = (id: string, roomTypes: GridRoomType[]): GridProperty => ({
  id,
  title: id,
  kind: "hotel",
  currency: "EUR",
  state: "live",
  groups: [],
  photoUrl: null,
  city: null,
  country: "PT",
  channels: [],
  markupBps: {},
  windowMonths: null,
  notes: {},
  seasons: [],
  roomTypes,
});
const stay = (id: string, from: string, to: string, over: Partial<Stay> = {}): Stay => ({
  bookingId: `b-${id}`,
  bookingRoomId: id,
  propertyId: "hotel",
  roomTypeId: "double",
  unitId: "r1",
  state: "expected",
  locked: false,
  from,
  to,
  guest: `Guest ${id}`,
  otaName: "direct",
  ...over,
});

const D0 = "2027-01-01";
const days = (n: number): string[] => Array.from({ length: n }, (_, i) => addDays(D0, i));
/** Any stay around a window that starts on D0. */
const anyStay = fc
  .tuple(fc.integer({ min: -40, max: 60 }), fc.integer({ min: 1, max: 45 }))
  .map(([a, n]) => ({ from: addDays(D0, a), to: addDays(D0, a + n) }));

describe("bars on the strip", () => {
  it("covers exactly the nights of the stay that are on screen", () => {
    fc.assert(
      fc.property(anyStay, fc.integer({ min: 1, max: 40 }), (s, n) => {
        const dates = days(n);
        const span = barSpan(s, dates, new Map(dates.map((d, i) => [d, i])));
        const slept = dates.filter((d) => covers(s, d));
        expect(span?.nights ?? 0).toBe(slept.length);
        if (!span) return;
        expect(dates[span.col]).toBe(slept[0]);
        // an end is cut only when the stay really goes on beyond the screen
        expect(span.cutStart).toBe(s.from < dates[0]!);
        expect(span.cutEnd).toBe(s.to > addDays(dates.at(-1)!, 1));
      }),
    );
  });
});

describe("bars on the month", () => {
  const month = fc
    .tuple(fc.integer({ min: 2024, max: 2032 }), fc.integer({ min: 1, max: 12 }))
    .map(([y, m]) => {
      const first = `${String(y)}-${String(m).padStart(2, "0")}-01`;
      const out: string[] = [];
      for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) out.push(d);
      return { first, dates: out };
    });

  it("puts every day under its weekday, once", () => {
    fc.assert(
      fc.property(month, ({ first, dates }) => {
        const weeks = weeksOf(first, dates);
        expect(weeks.flat().filter((d) => d !== null)).toEqual(dates);
        for (const week of weeks) {
          expect(week).toHaveLength(7);
          week.forEach((d, i) => {
            if (d) expect(mondayIndex(d)).toBe(i);
          });
        }
      }),
    );
  });

  it("splits a stay over the weeks without losing or repeating a night", () => {
    fc.assert(
      fc.property(
        month,
        fc.integer({ min: -50, max: 45 }),
        fc.integer({ min: 1, max: 60 }),
        ({ first, dates }, a, n) => {
          const s = { from: addDays(first, a), to: addDays(first, a + n) };
          const drawn = weeksOf(first, dates).flatMap((week) => {
            const p = weekPiece(s, week);
            return p ? week.slice(p.col, p.col + p.nights) : [];
          });
          expect(drawn).toEqual(dates.filter((d) => covers(s, d)));
        },
      ),
    );
  });

  it("rounds only the ends where the guest really arrives or leaves", () => {
    const week = days(7).map((_, i) => addDays("2027-01-04", i));
    expect(weekPiece({ from: "2027-01-02", to: "2027-01-06" }, week)).toEqual({
      col: 0,
      nights: 2,
      cutStart: true,
      cutEnd: false,
    });
    expect(weekPiece({ from: "2027-01-09", to: "2027-01-11" }, week)).toEqual({
      col: 5,
      nights: 2,
      cutStart: false,
      cutEnd: false,
    });
    expect(weekPiece({ from: "2027-01-10", to: "2027-01-12" }, week)).toMatchObject({
      col: 6,
      nights: 1,
      cutEnd: true,
    });
    expect(weekPiece({ from: "2027-01-01", to: "2027-01-04" }, week)).toBeNull();
  });
});

describe("rows", () => {
  const hotel = property("hotel", [roomType("double", ["r1", "r2"]), roomType("suite", ["r3"])]);
  const view = { collapsed: new Set<string>(), expanded: new Set<string>(), rooms: true };

  it("gives a row to every room where there is a choice, and to stays without one", () => {
    const waiting = [
      stay("w1", "2027-01-02", "2027-01-05", { unitId: null }),
      stay("w2", "2027-01-04", "2027-01-06", { unitId: null }),
      stay("w3", "2027-01-05", "2027-01-07", { unitId: null }),
    ];
    const rows = buildRows([hotel], [stay("s1", "2027-01-01", "2027-01-03"), ...waiting], view);
    expect(rows.map((r) => r.kind)).toEqual([
      "property",
      "room_type",
      "rate_plan",
      // w1 and w3 follow one another; w2 overlaps both
      "waiting",
      "waiting",
      "unit",
      "unit",
      "room_type",
      "rate_plan",
    ]);
    const lanes = rows.filter((r) => r.kind === "waiting");
    expect(lanes.map((l) => l.stays.map((s) => s.bookingRoomId))).toEqual([["w1", "w3"], ["w2"]]);
    expect(lanes.map((l) => [l.first, l.count])).toEqual([
      [true, 3],
      [false, 3],
    ]);
  });

  it("draws a stay on one row only", () => {
    const all = [
      stay("s1", "2027-01-01", "2027-01-03"),
      stay("s2", "2027-01-01", "2027-01-03", { unitId: "r2" }),
      stay("s3", "2027-01-01", "2027-01-03", { roomTypeId: "suite", unitId: "r3" }),
    ];
    const byType = new Map([
      ["double", all.slice(0, 2)],
      ["suite", all.slice(2)],
    ]);
    const drawn = buildRows([hotel], all, view).flatMap((r) =>
      staysOnRow(r, byType).map((s) => s.bookingRoomId),
    );
    expect([...drawn].sort()).toEqual(["s1", "s2", "s3"]);
  });
});

describe("gaps nobody can book", () => {
  it("finds the nights too few for the minimum stay and what opens them", () => {
    const free = (d: string): boolean => d >= "2027-01-03" && d <= "2027-01-04";
    const dates = days(8);
    const rt = roomType("flat", ["r1"], {
      cells: dates.map((d) => [d, free(d) ? 1 : 0, "synced", 1]),
      ratePlans: [
        {
          id: "plan",
          title: "Standard",
          parentRatePlanId: null,
          smart: "off",
          tips: [],
          cells: dates.map((d) => [d, { rate: 10_000, minStay: 3 }, "synced", 1]),
        },
      ],
    });
    const home = property("home", [rt]);
    const gaps = gapsOf(home, rt, rt.ratePlans[0]!, [], dates, D0);
    expect(gaps.map((g) => [g.from, g.to, g.nights])).toEqual([["2027-01-03", "2027-01-04", 2]]);
    expect(gapFix(gaps[0]!).map((x) => [x.cell[0], x.minStay])).toEqual([
      ["2027-01-03", 2],
      ["2027-01-04", 2],
    ]);
  });
});

describe("nights the booking rules keep", () => {
  const D = Array.from({ length: 8 }, (_, i) => `2027-02-0${String(i + 1)}`);
  /** Free from the 2nd to the 6th; `kept` says why guests are not offered some of them. */
  const gaps = (kept: Record<string, "notice" | "window" | "preparation">) => {
    const rt = roomType("flat", ["r1"], {
      cells: D.map((d, i) =>
        kept[d]
          ? [d, 1, "synced", 1, { n: 1, why: kept[d] }]
          : [d, i > 0 && i < 6 ? 1 : 0, "synced", 1],
      ),
    });
    rt.ratePlans[0]!.cells = D.map((d) => [d, { rate: 10_000, minStay: 4 }, "synced", 1]);
    return gapsOf(property("home", [rt]), rt, rt.ratePlans[0]!, [], D, D[0]!).map((g) => [
      g.from.slice(8),
      g.to.slice(8),
      g.nights,
    ]);
  };
  it("five free nights take a stay of four", () => expect(gaps({})).toEqual([]));
  it("nights kept for preparation make the gap shorter, down to one nobody can book", () => {
    expect(gaps({ "2027-02-02": "preparation", "2027-02-06": "preparation" })).toEqual([
      ["03", "05", 3],
    ]);
  });
  it("nights that open later are no gap: they can be booked then", () => {
    expect(gaps({ "2027-02-05": "window", "2027-02-06": "window" })).toEqual([]);
  });
});

describe("letting go of a stay", () => {
  const hotel = property("hotel", [
    roomType("double", ["r1", "r2"]),
    roomType("suite", ["r3", "r4"]),
  ]);
  const ana = stay("ana", "2027-01-05", "2027-01-08");
  const bo = stay("bo", "2027-01-06", "2027-01-08", { unitId: "r2" });
  const cy = stay("cy", "2027-01-07", "2027-01-09", { unitId: "r2" });
  const view = { collapsed: new Set<string>(), expanded: new Set<string>(), rooms: true };
  const drop = (d: Partial<StayDrag<Stay>>, all: Stay[], onto?: string) => {
    const rows = buildRows([hotel], all, view);
    const row = rows.find((r) => r.key === onto);
    return evaluateDrop(
      { item: ana, mode: "move", shift: 0, row: 0, ...d } as StayDrag<Stay>,
      row,
      roomPlanOf(hotel, all, []),
      say,
      "en",
    );
  };

  it("moves to a free room, trades with one guest, and refuses two", () => {
    expect(drop({}, [ana], "u:r2")).toMatchObject({
      kind: "rooms",
      moves: [{ bookingRoomId: "ana", unitId: "r2" }],
      with: null,
    });
    expect(drop({}, [ana, bo], "u:r2")).toMatchObject({ kind: "rooms", with: "bo" });
    expect(drop({}, [ana, bo, cy], "u:r2").kind).toBe("refused");
    expect(drop({}, [ana], "u:r3")).toMatchObject({ kind: "refused" });
  });

  it("asks about new dates of a stay sold here and leaves a channel's dates to the channel", () => {
    expect(drop({ mode: "end", shift: 2 }, [ana])).toMatchObject({
      kind: "dates",
      from: "2027-01-05",
      to: "2027-01-10",
    });
    const sold = { ...ana, otaName: "Airbnb" };
    expect(drop({ item: sold, mode: "end", shift: 2 }, [sold]).kind).toBe("refused");
    // its room is ours to choose all the same
    expect(drop({ item: sold }, [sold], "u:r2").kind).toBe("rooms");
  });

  it("never leaves a stay with less than a night", () => {
    fc.assert(
      fc.property(
        anyStay,
        fc.constantFrom("start" as const, "end" as const, "move" as const),
        fc.integer({ min: -90, max: 90 }),
        (s, mode, shift) => {
          const r = draggedDates({ item: { ...ana, ...s }, mode, shift } as StayDrag<Stay>);
          expect(r.from < r.to).toBe(true);
        },
      ),
    );
  });
});

describe("an open card", () => {
  it("shows the stay as the calendar has it, and keeps what it knew when the bar is gone", () => {
    const ana = stay("ana", "2027-01-05", "2027-01-08");
    const longer = { ...ana, to: "2027-01-09" };
    expect(asItIsNow([longer], ana)).toBe(longer);
    expect(asItIsNow([], ana)).toBe(ana);
  });
});
