import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import {
  hasBookingRules,
  nightsMoved,
  nightsOnOffer,
  NO_BOOKING_RULES,
  openDirect,
  openNights,
  openOnChannels,
  opensOn,
  refusedByRules,
  type BookingRules,
  type RoomUse,
} from "./booking-rules.js";

const rules = (r: Partial<BookingRules>): BookingRules => ({ ...NO_BOOKING_RULES, ...r });
const DAY0 = LocalDate.parse("2027-03-01");
const day = (n: number) => DAY0.plusDays(n).toString();
const nights = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from) }, (_, i) => day(from + i));
const empty = (rooms: number): RoomUse => ({ rooms, stays: [], blocks: [], outOfOrder: 0 });
/** A night nobody's rules touch: the limits are far away. */
const wide = { today: day(-400), first: day(-400), last: null, keepFrom: null };
const offered = (use: RoomUse, r: BookingRules, from: number, to: number, open = wide) =>
  nightsOnOffer(use, r, open, day(from), day(to)).map(openDirect);

describe("first and last night a guest can book (spec 06 §6.4)", () => {
  const at = (today: string, hour: number, r: Partial<BookingRules>) =>
    openNights(rules(r), { today, hour });

  it("no rules: tonight, and no end", () => {
    expect(at("2026-12-28", 23, {})).toEqual({
      today: "2026-12-28",
      first: "2026-12-28",
      last: null,
      keepFrom: null,
    });
    expect(hasBookingRules(NO_BOOKING_RULES)).toBe(false);
  });
  it("the same day until 18:00", () => {
    expect(at("2026-12-28", 17, { noticeUntil: 18 }).first).toBe("2026-12-28");
    expect(at("2026-12-28", 18, { noticeUntil: 18 }).first).toBe("2026-12-29");
  });
  it("two days before, and the hour moves it by one more", () => {
    expect(at("2026-12-28", 9, { noticeDays: 2 }).first).toBe("2026-12-30");
    expect(at("2026-12-28", 9, { noticeDays: 2, noticeUntil: 12 }).first).toBe("2026-12-30");
    expect(at("2026-12-28", 12, { noticeDays: 2, noticeUntil: 12 }).first).toBe("2026-12-31");
  });
  it("months ahead end on the same day of the month, or on its last one", () => {
    expect(at("2026-12-28", 9, { windowMonths: 6 }).last).toBe("2027-06-28");
    expect(at("2026-08-31", 9, { windowMonths: 6 }).last).toBe("2027-02-28");
  });
  it("a night opens on the first day it is within the months", () => {
    expect(opensOn("2027-06-28", 6)).toBe("2026-12-28");
    expect(opensOn("2027-03-31", 1)).toBe("2027-03-01");
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 800 }),
        fc.integer({ min: 1, max: 24 }),
        (n, months) => {
          const opens = opensOn(day(n), months);
          const last = (today: string) => at(today, 12, { windowMonths: months }).last!;
          expect(last(opens) >= day(n)).toBe(true);
          expect(last(LocalDate.parse(opens).minusDays(1).toString()) < day(n)).toBe(true);
        },
      ),
    );
  });
  it("a guest who asks too late or too far ahead hears why", () => {
    const r = rules({ noticeDays: 2, windowMonths: 1 });
    const open = openNights(r, { today: "2026-06-01", hour: 10 });
    const ask = (arrivalDate: string, departureDate: string) =>
      refusedByRules(r, open, { arrivalDate, departureDate });
    expect(ask("2026-06-02", "2026-06-05")).toEqual({ why: "too_late" });
    expect(ask("2026-06-03", "2026-07-02")).toBeNull();
    // the last night counts, not the day of leaving
    expect(ask("2026-06-30", "2026-07-03")).toEqual({ why: "too_far", opensOn: "2026-06-02" });
    expect(
      refusedByRules(
        NO_BOOKING_RULES,
        openNights(NO_BOOKING_RULES, { today: "2026-06-01", hour: 23 }),
        { arrivalDate: "2026-06-01", departureDate: "2028-06-01" },
      ),
    ).toBeNull();
  });

  it("rooms kept for direct guests are let go some days before", () => {
    expect(at("2026-12-28", 9, { keepRooms: 1 }).keepFrom).toBe("2026-12-28");
    // seven days before means that the 4th, a week from now, is on the channels already
    expect(at("2026-12-28", 9, { keepRooms: 1, releaseDays: 7 }).keepFrom).toBe("2027-01-05");
    expect(at("2026-12-28", 9, { keepRooms: 1, releaseDays: 0 }).keepFrom).toBe("2026-12-29");
  });
});

describe("nights to count again as time goes by", () => {
  it("the first night closes, the last one opens, a kept room is let go", () => {
    const r = rules({ noticeDays: 1, windowMonths: 1, keepRooms: 1, releaseDays: 3 });
    const before = openNights(r, { today: "2027-01-10", hour: 9 });
    const now = openNights(r, { today: "2027-01-11", hour: 0 });
    expect(nightsMoved(before, now, "2028-01-01")).toEqual([
      { from: "2027-01-11", to: "2027-01-11" },
      { from: "2027-02-11", to: "2027-02-11" },
      { from: "2027-01-14", to: "2027-01-14" },
    ]);
    expect(nightsMoved(now, now, "2028-01-01")).toEqual([]);
  });
  it("a worker that was away for a week catches up, and never touches the past", () => {
    const r = rules({ noticeDays: 2, windowMonths: 3 });
    const before = openNights(r, { today: "2027-01-10", hour: 9 });
    const now = openNights(r, { today: "2027-01-17", hour: 9 });
    expect(nightsMoved(before, now, "2028-01-01")).toEqual([
      { from: "2027-01-17", to: "2027-01-18" },
      { from: "2027-04-11", to: "2027-04-17" },
    ]);
  });
  it("never applied yet: everything from today", () => {
    const now = openNights(rules({ noticeDays: 2 }), { today: "2027-01-10", hour: 9 });
    expect(nightsMoved(null, now, "2027-06-30")).toEqual([
      { from: "2027-01-10", to: "2027-06-30" },
    ]);
  });
  it("counts every night whose answer differs, for any two moments", () => {
    fc.assert(
      fc.property(
        fc.record({
          noticeDays: fc.integer({ min: 0, max: 10 }),
          noticeUntil: fc.option(fc.integer({ min: 1, max: 23 })),
          windowMonths: fc.option(fc.integer({ min: 1, max: 3 })),
          gapNights: fc.constant(0),
          keepRooms: fc.integer({ min: 0, max: 2 }),
          releaseDays: fc.option(fc.integer({ min: 0, max: 20 })),
        }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 23 }),
        (r, today, hour, later, laterHour) => {
          const before = openNights(r, { today: day(today), hour });
          const now = openNights(r, {
            today: day(today + later),
            hour: later === 0 ? Math.max(hour, laterHour) : laterHour,
          });
          const end = day(today + 140);
          const moved = new Set(
            nightsMoved(before, now, end).flatMap((m) =>
              nights(
                DAY0.daysUntil(LocalDate.parse(m.from)),
                DAY0.daysUntil(LocalDate.parse(m.to)) + 1,
              ),
            ),
          );
          const a = nightsOnOffer(empty(3), r, before, now.today, end);
          const b = nightsOnOffer(empty(3), r, now, now.today, end);
          for (const [i, n] of b.entries())
            if (openDirect(n) !== openDirect(a[i]!) || openOnChannels(n) !== openOnChannels(a[i]!))
              expect(moved.has(n.date)).toBe(true);
        },
      ),
    );
  });
});

describe("nights on offer", () => {
  it("without rules it is the plain count: rooms less stays, blocks and rooms out of order", () => {
    const use: RoomUse = {
      rooms: 4,
      stays: [
        { nights: nights(1, 3), unitId: null },
        { nights: nights(2, 4), unitId: "u1", rooms: 1 },
        { nights: nights(2, 3), unitId: null, rooms: 2 },
      ],
      blocks: [{ from: day(2), to: day(3), unitId: "u2" }],
      outOfOrder: 0,
    };
    const got = nightsOnOffer(use, NO_BOOKING_RULES, wide, day(0), day(4));
    expect(got.map((n) => n.available)).toEqual([4, 3, 0, 3, 4]);
    expect(got.map((n) => n.overbookedBy)).toEqual([0, 0, 1, 0, 0]);
    expect(got.every((n) => n.kept === 0 && n.why === null && n.keptDirect === 0)).toBe(true);
    expect(offered({ ...empty(2), outOfOrder: 1 }, NO_BOOKING_RULES, 0, 1)).toEqual([1, 1]);
  });

  it("nights before the first and after the last one are free, but not for guests", () => {
    const open = { today: day(0), first: day(2), last: day(4), keepFrom: null };
    const got = nightsOnOffer(empty(1), NO_BOOKING_RULES, open, day(-1), day(6));
    expect(got.map((n) => n.why)).toEqual([
      null,
      "notice",
      "notice",
      null,
      null,
      null,
      "window",
      "window",
    ]);
    expect(got.every((n) => n.available === 1)).toBe(true);
  });

  it("one night free between stays: one after a departure and one before an arrival", () => {
    const use: RoomUse = {
      ...empty(1),
      stays: [
        { nights: nights(3, 5), unitId: null },
        { nights: nights(8, 10), unitId: null },
      ],
    };
    //  0  1  2  3  4  5  6  7  8  9 10 11
    //        ·  A  A  ·  ✓  ·  B  B  ·
    expect(offered(use, rules({ gapNights: 1 }), 0, 11)).toEqual([
      1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ]);
    const kept = nightsOnOffer(use, rules({ gapNights: 1 }), wide, day(0), day(11));
    expect(kept.filter((n) => n.why === "preparation").map((n) => n.date)).toEqual(
      [2, 5, 7, 10].map(day),
    );
  });

  it("the host's own block keeps its own nights and no more", () => {
    const use: RoomUse = { ...empty(1), blocks: [{ from: day(3), to: day(5), unitId: null }] };
    expect(offered(use, rules({ gapNights: 2 }), 1, 6)).toEqual([1, 1, 0, 0, 1, 1]);
  });

  it("a room under repair right after a stay is prepared during the repair", () => {
    const use: RoomUse = {
      rooms: 2,
      stays: [{ nights: nights(1, 3), unitId: "a" }],
      blocks: [{ from: day(3), to: day(5), unitId: "a" }],
      outOfOrder: 0,
    };
    expect(offered(use, rules({ gapNights: 1 }), 0, 5)).toEqual([1, 1, 1, 1, 1, 2]);
  });

  it("two stays that already touch in one room take one room, not two", () => {
    const use: RoomUse = {
      rooms: 2,
      stays: [
        { nights: nights(1, 3), unitId: "a" },
        { nights: nights(3, 5), unitId: "a" },
      ],
      blocks: [],
      outOfOrder: 0,
    };
    expect(offered(use, rules({ gapNights: 1 }), 0, 6)).toEqual([1, 1, 1, 1, 1, 1, 2]);
  });

  it("a room kept for direct guests is on the host's site and not on the channels", () => {
    const open = { today: day(0), first: day(0), last: null, keepFrom: day(2) };
    const got = nightsOnOffer(empty(2), rules({ keepRooms: 1 }), open, day(0), day(3));
    expect(got.map(openDirect)).toEqual([2, 2, 2, 2]);
    expect(got.map(openOnChannels)).toEqual([2, 2, 1, 1]);
    // the only room of a type stays on the channels
    const one = nightsOnOffer(empty(1), rules({ keepRooms: 1 }), open, day(0), day(3));
    expect(one.map(openOnChannels)).toEqual([1, 1, 1, 1]);
  });

  it("nights another site keeps closed take what is left, and never more", () => {
    const closed = { from: day(1), to: day(4), unitId: null, soft: true };
    const perhaps = { nights: nights(1, 4), unitId: null, soft: true };
    const guest = { nights: nights(2, 5), unitId: null };
    const gap1 = rules({ gapNights: 1 });
    const got = (use: Partial<RoomUse>, rooms = 1) =>
      nightsOnOffer({ ...empty(rooms), ...use }, gap1, wide, day(0), day(6));
    // nobody else is there: closed, and prepared for if it may be a guest
    expect(got({ blocks: [closed] }).map(openDirect)).toEqual([1, 0, 0, 0, 1, 1, 1]);
    expect(got({ stays: [perhaps] }).map(openDirect)).toEqual([0, 0, 0, 0, 0, 1, 1]);
    // with a guest of ours in the one room there is nothing to be one too many of
    for (const n of got({ blocks: [closed], stays: [guest, perhaps] }))
      expect(n.overbookedBy).toBe(0);
    // one of two rooms, whichever it is
    expect(got({ blocks: [closed], stays: [guest] }, 2).map((n) => n.available)).toEqual([
      2, 1, 0, 0, 1, 2, 2,
    ]);
  });

  it("what is soft counts like the rest while there is room, and raises no alarm when there is none", () => {
    const some = (max: number) =>
      fc.array(
        fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 1, max: 6 }), fc.boolean()),
        { maxLength: max },
      );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 0, max: 2 }),
        some(6),
        some(4),
        (rooms, gap, stays, blocks) => {
          const count = (with_: "as it is" | "all hard" | "without") => {
            const kept = (soft: boolean) => with_ !== "without" || !soft;
            const mark = (soft: boolean) => (soft && with_ === "as it is" ? { soft } : {});
            const use: RoomUse = {
              rooms,
              stays: stays.flatMap(([a, n, soft]) =>
                kept(soft) ? [{ nights: nights(a, a + n), unitId: null, ...mark(soft) }] : [],
              ),
              blocks: blocks.flatMap(([a, n, soft]) =>
                kept(soft) ? [{ from: day(a), to: day(a + n), unitId: null, ...mark(soft) }] : [],
              ),
              outOfOrder: 0,
            };
            return nightsOnOffer(use, rules({ gapNights: gap }), wide, day(0), day(28));
          };
          const [soft, hard, without] = [count("as it is"), count("all hard"), count("without")];
          for (const [i, n] of soft.entries()) {
            expect(n.available).toBe(hard[i]!.available);
            // whoever is one too many is so without the other site as well
            expect(n.overbookedBy).toBe(without[i]!.overbookedBy);
            expect(openDirect(n)).toBeLessThanOrEqual(openDirect(without[i]!));
          }
          if (hard.every((n) => n.overbookedBy === 0))
            expect(soft.map(openDirect)).toEqual(hard.map(openDirect));
        },
      ),
    );
  });

  /** The true answer: can the stays and one more be put into the rooms, each with its nights after? */
  const canPlace = (rooms: number, stays: Array<[number, number]>, gap: number): boolean => {
    const ends = new Array<number>(rooms).fill(-Infinity);
    for (const [a, b] of [...stays].sort((x, y) => x[0] - y[0])) {
      const free = ends.findIndex((e) => e <= a);
      if (free < 0) return false;
      ends[free] = b + gap;
    }
    return true;
  };

  it("a night is offered exactly when one more stay of that night fits into the rooms", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 25 }), fc.integer({ min: 1, max: 6 })), {
          maxLength: 9,
        }),
        (rooms, gap, raw) => {
          // only stays that respect the rule themselves, as after some time under it
          const stays: Array<[number, number]> = [];
          for (const [a, n] of raw)
            if (canPlace(rooms, [...stays, [a, a + n]], gap)) stays.push([a, a + n]);
          const use: RoomUse = {
            ...empty(rooms),
            stays: stays.map(([a, b]) => ({ nights: nights(a, b), unitId: null })),
          };
          const got = offered(use, rules({ gapNights: gap }), 0, 34);
          for (let t = 0; t <= 34; t++)
            expect(got[t]! > 0).toBe(canPlace(rooms, [...stays, [t, t + 1]], gap));
          // and a longer stay fits exactly when each of its nights is offered
          for (let t = 0; t <= 30; t += 3)
            expect(got.slice(t, t + 4).every((n) => n > 0)).toBe(
              canPlace(rooms, [...stays, [t, t + 4]], gap),
            );
        },
      ),
    );
  });

  it("never offers more than is free, and never a room twice", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 0, max: 3 }),
        fc.array(
          fc.tuple(
            fc.integer({ min: 0, max: 20 }),
            fc.integer({ min: 1, max: 6 }),
            fc.option(fc.constantFrom("a", "b", "c")),
          ),
          { maxLength: 8 },
        ),
        fc.array(
          fc.tuple(
            fc.integer({ min: 0, max: 20 }),
            fc.integer({ min: 1, max: 6 }),
            fc.option(fc.constantFrom("a", "b", "c")),
          ),
          { maxLength: 3 },
        ),
        (rooms, gap, stays, blocks) => {
          const use: RoomUse = {
            rooms,
            stays: stays.map(([a, n, unitId]) => ({ nights: nights(a, a + n), unitId })),
            blocks: blocks.map(([a, n, unitId]) => ({ from: day(a), to: day(a + n), unitId })),
            outOfOrder: 0,
          };
          const plain = nightsOnOffer(use, NO_BOOKING_RULES, wide, day(0), day(28));
          const ruled = nightsOnOffer(
            use,
            rules({ gapNights: gap, keepRooms: 1 }),
            wide,
            day(0),
            day(28),
          );
          for (const [i, n] of ruled.entries()) {
            expect(n.available).toBe(plain[i]!.available);
            expect(n.kept).toBeGreaterThanOrEqual(0);
            expect(openDirect(n)).toBeLessThanOrEqual(n.available);
            expect(openOnChannels(n)).toBeLessThanOrEqual(openDirect(n));
          }
          if (gap === 0) expect(ruled.map(openDirect)).toEqual(plain.map(openDirect));
        },
      ),
    );
  });
});
