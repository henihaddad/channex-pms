import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addDays,
  covers,
  mondayIndex,
  NOTHING_BOOKED,
  type Block,
  type Elsewhere,
  type FromLink,
  type GridProperty,
  type GridRoomType,
  type Stay,
  type Taken,
} from "@/components/calendar-shared";
import type { CalendarLabels } from "@/components/calendar-labels";
import { draggedDates, evaluateDrop } from "./drop";
import { asItIsNow, canStillMove, freeFor, gapFix, gapsOf, roomPlanOf } from "./model";
import { weekPiece, weeksOf } from "./month-weeks";
import { blockWords, inLanes, lanesOf, rowBars, takenWords, whoHas, type Span } from "./row-bars";
import { barsOnRow, blocksOnRow, buildRows, byRoomType, rowHeight } from "./rows";
import { barSpan, barTop } from "./stay-bar";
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
  gone: false,
  from,
  to,
  guest: `Guest ${id}`,
  otaName: "direct",
  ...over,
});

const vrbo: FromLink = { id: "l1", name: "Vrbo", site: "vrbo", mayOpen: true, mayTypeIn: true };
const there = (id: string, from: string, to: string, over: Partial<Elsewhere> = {}): Elsewhere => ({
  id,
  propertyId: "hotel",
  roomTypeId: "double",
  from,
  to,
  link: vrbo,
  ...over,
});
const block = (id: string, from: string, to: string, over: Partial<Block> = {}): Block => ({
  ...there(id, from, to),
  unitId: null,
  reason: "maintenance",
  note: null,
  link: null,
  ...over,
});
const booked = (stays: Stay[], over: Partial<typeof NOTHING_BOOKED> = {}) => ({
  ...NOTHING_BOOKED,
  stays,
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
    const s1 = stay("s1", "2027-01-01", "2027-01-03");
    const rows = buildRows([hotel], booked([s1, ...waiting]), view);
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
    const on = { stays: byRoomType(all), elsewhere: new Map(), taken: new Map() };
    const drawn = buildRows([hotel], booked(all), view).flatMap((r) =>
      barsOnRow(r, on).map((b) => b.stay!.bookingRoomId),
    );
    expect([...drawn].sort()).toEqual(["s1", "s2", "s3"]);
  });

  it("gives guests of linked sites a line of their own where nobody knows their room", () => {
    const [g1, g2, one] = [
      there("g1", "2027-01-01", "2027-01-04"),
      there("g2", "2027-01-03", "2027-01-05"),
      there("g3", "2027-01-01", "2027-01-02", { roomTypeId: "suite" }),
    ];
    const shut = block("b1", "2027-01-04", "2027-01-06", { reason: "calendar_link", link: vrbo });
    const paint = block("b2", "2027-01-01", "2027-01-02", { unitId: "r2" });
    const on = booked([], { elsewhere: [g1, g2, one], blocks: [shut, paint] });
    const rows = buildRows([hotel], on, view);
    expect(rows.map((r) => r.kind).filter((k) => k === "linked" || k === "unit")).toEqual([
      // two guests on the 3rd, and nights the site keeps closed behind the first of them
      "linked",
      "linked",
      "unit",
      "unit",
    ]);
    const linked = rows.filter((r) => r.kind === "linked");
    expect(linked.map((r) => r.guests.map((g) => g.id))).toEqual([["g1"], ["g2"]]);
    expect(linked.map((r) => r.closed.map((b) => b.id))).toEqual([["b1"], []]);
    const maps = { stays: new Map(), elsewhere: byRoomType(on.elsewhere), taken: new Map() };
    const drawn = rows.flatMap((r) => barsOnRow(r, maps).map((b) => b.there!.id));
    // the only suite is one row, with its bar on it
    expect([...drawn].sort()).toEqual(["g1", "g2", "g3"]);
    // one of two rooms is not the whole type, whoever closed it
    const byType = byRoomType(on.blocks);
    const type = rows.find((r) => r.kind === "room_type" && r.key === "double")!;
    expect(blocksOnRow(type, byType)).toEqual([]);
    expect(rows.flatMap((r) => blocksOnRow(r, byType).map((b) => b.id)).sort()).toEqual([
      "b1",
      "b2",
    ]);
    // without a row for every room, the figure of the type says it
    expect(buildRows([hotel], on, { ...view, rooms: false }).some((r) => r.kind === "linked")).toBe(
      false,
    );
  });

  it("nights slept before a move stay in their room, and wait for none", () => {
    const [here, nowhere] = [
      stay("s1", "2027-01-01", "2027-01-03", { gone: true }),
      stay("s2", "2027-01-01", "2027-01-03", { gone: true, unitId: null }),
    ];
    const rows = buildRows([hotel], booked([here, nowhere]), view);
    expect(rows.filter((r) => r.kind === "waiting")).toEqual([]);
    expect(rows.flatMap((r) => (r.kind === "unit" ? r.stays : []))).toEqual([here]);
    // and nobody has to go around them
    expect(roomPlanOf(hotel, [here, nowhere], []).stays).toEqual([]);
  });
});

describe("bars that share nights", () => {
  const night = (n: number): string => addDays(D0, n);
  const span = (from: number, length: number): Span => ({
    from: night(from),
    to: night(from + length),
  });
  const overlap = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;

  it("leaves stays that follow each other on the same day in one lane", () => {
    const [ana, tom] = [span(0, 3), span(3, 2)];
    expect(inLanes([tom, ana])).toEqual([
      { bar: ana, lane: 0, of: 1 },
      { bar: tom, lane: 0, of: 1 },
    ]);
  });

  it("puts two guests in one room above each other, and nobody else", () => {
    const [ana, tom, later] = [span(0, 3), span(2, 3), span(6, 1)];
    expect(inLanes([ana, tom, later])).toEqual([
      { bar: ana, lane: 0, of: 2 },
      { bar: tom, lane: 1, of: 2 },
      { bar: later, lane: 0, of: 1 },
    ]);
  });

  it("never draws one bar over another, and never makes a bar lower than it has to be", () => {
    let crowded = 0;
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 1, max: 6 })), {
          maxLength: 12,
        }),
        (raw) => {
          const bars = raw.map(([from, length]) => span(from, length));
          const drawn = inLanes(bars);
          expect(drawn).toHaveLength(bars.length);
          const row = { h: 0 };
          row.h = rowHeight(undefined, Math.max(1, ...drawn.map((d) => d.of)));
          for (const a of drawn) {
            expect(a.lane).toBeLessThan(a.of);
            // inside the row, and clear of the bar above it
            expect(barTop(row.h, a)).toBeGreaterThanOrEqual(0);
            expect(barTop(row.h, a) + 25).toBeLessThanOrEqual(row.h);
            for (const b of drawn)
              if (a !== b && overlap(a.bar, b.bar)) {
                expect(b.of).toBe(a.of);
                expect(Math.abs(barTop(row.h, a) - barTop(row.h, b))).toBeGreaterThanOrEqual(27);
              }
          }
          // as many lanes as guests on the fullest night of the group, which is as few as can be
          for (const a of drawn) {
            const most = Math.max(
              ...Array.from({ length: 27 }, (_, n) => {
                const here = drawn.filter((d) => overlap(d.bar, span(n, 1)));
                return here.some((d) => d.of === a.of) ? here.length : 0;
              }),
            );
            expect(a.of).toBeLessThanOrEqual(most);
            if (a.of > 1) crowded += 1;
          }
        },
      ),
    );
    expect(crowded).toBeGreaterThan(50);
  });

  const L = {
    guest: "Guest",
    guestFrom: "Guest from {site}",
    closedOn: "Closed on {site}",
    blocked: "Blocked",
    block_maintenance: "Maintenance",
    doubleBooking: "Double booking",
    takenBy: "{place} · {who}",
    takenMany: "{n, plural, one {# stay} other {# stays}} · {place}",
  } as CalendarLabels;
  const nobody = {
    bookingId: null,
    bookingRoomId: null,
    guest: "",
    reason: null,
    entryId: null,
    link: null,
  };
  const taken = (from: string, to: string, over: Partial<Taken> = {}): Taken => ({
    propertyId: "flat",
    roomTypeId: "flat",
    from,
    to,
    places: [{ propertyTitle: "Villa", roomTypeTitle: "Villa", nextDoor: false }],
    count: 1,
    only: { ...nobody, bookingId: "b-tom", bookingRoomId: "tom", guest: "Tom Berger" },
    ...over,
  });

  it("says a double booking on both bars, and who has the nights", () => {
    const ana = stay("ana", "2027-01-01", "2027-01-04");
    const bars = rowBars({ stays: [ana], taken: [taken("2027-01-03", "2027-01-06")] });
    expect(bars.map((b) => [b.double, b.of])).toEqual([
      [true, 2],
      [true, 2],
    ]);
    expect(lanesOf(bars)).toBe(2);
    expect(whoHas(bars, L, "Direct", "en")).toBe(
      "Double booking · Guest ana · Direct · Villa · Tom Berger",
    );
    expect(whoHas([], L, "Direct", "en")).toBeNull();
  });

  it("calls a guest of a linked site by the site, beside whoever else has the nights", () => {
    const bars = rowBars({
      stays: [stay("ana", "2027-01-01", "2027-01-04")],
      elsewhere: [there("g1", "2027-01-03", "2027-01-05")],
    });
    expect(bars.map((b) => [b.there?.id ?? "ana", b.double, b.of])).toEqual([
      ["ana", true, 2],
      ["g1", true, 2],
    ]);
    expect(whoHas(bars, L, "Direct", "en")).toBe(
      "Double booking · Guest ana · Direct · Guest from Vrbo",
    );
    // the other listings of the same rooms name them too, and nights the site only keeps closed
    const by = (reason: string | null) =>
      takenWords(taken(D0, "2027-01-02", { only: { ...nobody, reason, link: vrbo } }), L, "en");
    expect([by(null), by("calendar_link")]).toEqual([
      "Villa · Guest from Vrbo",
      "Villa · Closed on Vrbo",
    ]);
    expect(blockWords(block("b1", D0, "2027-01-02", { link: vrbo }), L)).toBe("Closed on Vrbo");
    expect(blockWords(block("b1", D0, "2027-01-02"), L)).toBe("Maintenance");
  });

  it("draws the next guest beside one who never came, without calling it a double booking", () => {
    const [never, next] = [
      stay("ana", "2027-01-01", "2027-01-04", { state: "no_show" }),
      stay("bo", "2027-01-02", "2027-01-04"),
    ];
    expect(rowBars({ stays: [never, next] }).map((b) => [b.of, b.double])).toEqual([
      [2, false],
      [2, false],
    ]);
  });

  it("names the place that took the nights: a room next door, a block, several stays", () => {
    expect(
      takenWords(
        taken(D0, "2027-01-02", {
          places: [{ propertyTitle: "Villa", roomTypeTitle: "Garden flat", nextDoor: true }],
          only: { ...nobody, reason: "maintenance" },
        }),
        L,
        "en",
      ),
    ).toBe("Garden flat · Maintenance");
    expect(takenWords(taken(D0, "2027-01-02", { count: 3, only: null }), L, "en")).toBe(
      "3 stays · Villa",
    );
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
  const flat = property("flat", [roomType("flat", ["f1"])]);
  const inn = property("inn", [roomType("attic", ["a1"]), roomType("cellar", ["c1"])]);
  const view = { collapsed: new Set<string>(), expanded: new Set<string>(), rooms: true };
  const drop = (d: Partial<StayDrag<Stay>>, all: Stay[], onto?: string, free = true) => {
    const rows = buildRows([hotel, flat, inn], booked(all), view);
    const row = rows.find((r) => r.key === onto);
    if (onto) expect(row).toBeDefined();
    return evaluateDrop(
      { item: ana, mode: "move", shift: 0, row: 0, ...d } as StayDrag<Stay>,
      row,
      { plan: roomPlanOf(hotel, all, []), today: D0, fits: () => free },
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
  });

  it("opens the page that moves a stay when it is let go over another place that is free", () => {
    // a listing with one price is one row; in a hotel, any row of another type will do
    for (const [onto, to] of [
      ["flat-plan", "flat"],
      ["u:r3", "suite"],
      ["attic", "attic"],
    ] as const)
      expect(drop({}, [ana], onto)).toMatchObject({
        kind: "elsewhere",
        href: `/reservations/b-ana/move?room=ana&to=${to}`,
      });
    expect(drop({}, [ana], "flat-plan", false)).toMatchObject({
      kind: "refused",
      label: 'refused.not_free {"place":"flat"}',
    });
    // the name of a place with several types of room says nothing about which
    expect(drop({}, [ana], "inn").kind).toBe("none");
  });

  it("keeps the nights of a stay that is carried to another place, however the hand drifts", () => {
    const rows = buildRows([hotel, flat], booked([ana]), view);
    const drag = { item: ana, mode: "move", shift: 2, row: 0, fromRow: 0 } as StayDrag<Stay>;
    const over = (key: string) => rows.find((r) => r.key === key);
    expect(draggedDates(drag, over("flat-plan"))).toEqual({ from: ana.from, to: ana.to });
    expect(draggedDates(drag, over("u:r2")).from).toBe("2027-01-07");
    expect(drop({ shift: 2 }, [ana], "flat-plan").kind).toBe("elsewhere");
  });

  it("leaves a stay where it is that is over, locked, or was slept before a move", () => {
    for (const [over, why] of [
      [{ state: "checked_out" }, "left"],
      [{ state: "no_show" }, "left"],
      [{ from: "2026-12-28", to: D0 }, "left"],
      [{ locked: true }, "locked"],
    ] as const) {
      const s = { ...ana, ...over };
      expect(drop({ item: s }, [s], "flat-plan")).toMatchObject({
        kind: "refused",
        label: `refused.${why} {"guest":"Guest ana"}`,
      });
    }
    expect(canStillMove(ana, D0)).toBe(true);
    expect(canStillMove({ ...ana, gone: true }, D0)).toBe(false);
  });

  it("fits where every night from tonight on is free, its own rooms included", () => {
    const villa = (left: number[]): GridRoomType =>
      roomType("villa", ["v1"], {
        cells: left.map((n, i) => [addDays("2027-01-04", i), n, "synced", 1]),
      });
    const dates = days(14);
    expect(freeFor(villa([0, 1, 1, 1, 0]), ana, [], dates, D0)).toBe(true);
    expect(freeFor(villa([0, 1, 0, 1, 0]), ana, [], dates, D0)).toBe(false);
    // tonight is the 7th: the nights before are slept
    expect(freeFor(villa([0, 1, 0, 1, 0]), ana, [], dates, "2027-01-07")).toBe(true);
    const by = (bookingRoomId: string | null): Taken => ({
      propertyId: "villa",
      roomTypeId: "villa",
      from: "2027-01-06",
      to: "2027-01-07",
      places: [],
      count: bookingRoomId ? 1 : 2,
      only: bookingRoomId
        ? { bookingId: "b", bookingRoomId, guest: "", reason: null, entryId: null, link: null }
        : null,
    });
    expect(freeFor(villa([0, 1, 0, 1, 0]), ana, [by("ana")], dates, D0)).toBe(true);
    expect(freeFor(villa([0, 1, 0, 1, 0]), ana, [by("bo")], dates, D0)).toBe(false);
    expect(freeFor(villa([0, 1, 0, 1, 0]), ana, [by(null)], dates, D0)).toBe(false);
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
    // the nights before a move are not where the guest is
    expect(asItIsNow([{ ...ana, gone: true }, longer], ana)).toBe(longer);
  });
});
