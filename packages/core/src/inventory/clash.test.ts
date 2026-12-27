import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { doubleBookings, type ClosedUnits, type DoubleBooking, type PlacedStay } from "./clash.js";
import { oneNight } from "./shared-fixtures.js";
import { takenBy, type RoomTypePart } from "./shared.js";

const nights = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, i) => `2027-06-${String(from + i).padStart(2, "0")}`);
const stay = (id: string, roomTypeId: string, from: number, to: number): PlacedStay => ({
  id,
  roomTypeId,
  nights: nights(from, to),
});
const part = (wholeId: string, partId: string, units = 1): RoomTypePart => ({
  wholeId,
  partId,
  units,
});
const FLAT = [{ id: "flat", count: 1 }];
const HOUSE = ["villa", "upstairs", "garden"].map((id) => ({ id, count: 1 }));
const VILLA = [part("villa", "upstairs"), part("villa", "garden")];

describe("double bookings", () => {
  it("finds two stays in one flat and says on which nights", () => {
    const found = doubleBookings({
      types: FLAT,
      parts: [],
      stays: [stay("ana", "flat", 3, 6), stay("tom", "flat", 5, 9), stay("eva", "flat", 9, 12)],
      closed: [],
    });
    expect(found).toEqual([
      {
        kind: "stays",
        stayIds: ["ana", "tom"],
        nights: ["2027-06-05"],
        by: 1,
        solvedBy: ["ana", "tom"],
      },
    ]);
  });

  it("leaves a changeover day alone", () => {
    const back = [stay("ana", "flat", 3, 6), stay("tom", "flat", 6, 9)];
    expect(doubleBookings({ types: FLAT, parts: [], stays: back, closed: [] })).toEqual([]);
  });

  it("sees a villa and its upstairs as one house, and that the villa has to move", () => {
    const [found, ...more] = doubleBookings({
      types: HOUSE,
      parts: VILLA,
      stays: [
        stay("ana", "villa", 3, 6),
        stay("tom", "upstairs", 4, 5),
        stay("eva", "garden", 5, 8),
      ],
      closed: [],
    });
    expect(more).toEqual([]);
    expect(found).toMatchObject({
      stayIds: ["ana", "tom", "eva"],
      nights: ["2027-06-04", "2027-06-05"],
      solvedBy: ["ana"],
    });
    const apart = [stay("tom", "upstairs", 4, 8), stay("eva", "garden", 4, 8)];
    expect(doubleBookings({ types: HOUSE, parts: VILLA, stays: apart, closed: [] })).toEqual([]);
  });

  it("says when it takes more than one move", () => {
    const three = [stay("a", "flat", 1, 3), stay("b", "flat", 1, 3), stay("c", "flat", 1, 3)];
    expect(doubleBookings({ types: FLAT, parts: [], stays: three, closed: [] })).toMatchObject([
      { stayIds: ["a", "b", "c"], by: 2, solvedBy: [] },
    ]);
  });

  it("keeps a guest on closed nights apart from two guests", () => {
    const closed: ClosedUnits[] = nights(4, 8).map((date) => ({
      roomTypeId: "flat",
      date,
      units: 1,
    }));
    expect(
      doubleBookings({ types: FLAT, parts: [], stays: [stay("ana", "flat", 3, 6)], closed }),
    ).toEqual([
      {
        kind: "closed",
        stayIds: ["ana"],
        nights: ["2027-06-04", "2027-06-05"],
        by: 1,
        solvedBy: ["ana"],
      },
    ]);
    // closed nights nobody booked are not a problem, nor is one closed room of five with four guests
    expect(doubleBookings({ types: FLAT, parts: [], stays: [], closed })).toEqual([]);
    expect(
      doubleBookings({
        types: [{ id: "flat", count: 5 }],
        parts: [],
        stays: ["a", "b", "c", "d"].map((id) => stay(id, "flat", 4, 6)),
        closed,
      }),
    ).toEqual([]);
  });

  it("agrees with the calendar on every night, whatever was sold and closed", () => {
    const links: RoomTypePart[][] = [
      [],
      VILLA,
      [part("villa", "upstairs", 2)],
      [part("villa", "garden"), part("garden", "upstairs")],
    ];
    const ids = HOUSE.map((t) => t.id);
    let short = 0;
    let alone = 0;
    fc.assert(
      fc.property(
        fc.constantFrom(...links),
        fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 3, maxLength: 3 }),
        fc.array(
          fc.record({
            type: fc.constantFrom(...ids),
            from: fc.integer({ min: 1, max: 6 }),
            length: fc.integer({ min: 1, max: 4 }),
          }),
          { maxLength: 7 },
        ),
        fc.array(
          fc.record({ type: fc.constantFrom(...ids), day: fc.integer({ min: 1, max: 9 }) }),
          {
            maxLength: 3,
          },
        ),
        (parts, counts, booked, shut) => {
          const types = ids.map((id, i) => ({ id, count: counts[i]! }));
          const stays = booked.map((b, i) =>
            stay(`s${String(i)}`, b.type, b.from, b.from + b.length),
          );
          const closed = shut.map((c) => ({
            roomTypeId: c.type,
            date: nights(c.day, c.day + 1)[0]!,
            units: 1,
          }));
          const found = doubleBookings({ types, parts, stays, closed });
          const wrong = (these: readonly PlacedStay[], date: string): boolean => {
            const used = (id: string) =>
              these.filter((s) => s.roomTypeId === id && s.nights.includes(date)).length +
              closed.filter((c) => c.roomTypeId === id && c.date === date).length;
            const there = these.filter((s) => s.nights.includes(date));
            const free = oneNight(
              types.map((t) => ({ ...t, used: used(t.id) })),
              parts,
            );
            // a night is wrong when there is too little of something a guest there needs
            return [...free].some(
              ([id, n]) =>
                n.overbookedBy > 0 && there.some((s) => takenBy(parts, s.roomTypeId).has(id)),
            );
          };
          const said = new Set(found.flatMap((f) => f.nights));
          for (const date of nights(1, 11)) expect(said.has(date)).toBe(wrong(stays, date));
          /** One of `f`'s guests is still short of something on one of its nights. */
          const lacking = (these: readonly PlacedStay[], f: DoubleBooking): boolean =>
            f.nights.some((date) =>
              types.some(({ id, count }) => {
                const need = (type: string) => takenBy(parts, type).get(id) ?? 0;
                const there = these.filter((s) => s.nights.includes(date) && need(s.roomTypeId));
                const guests = there.reduce((n, s) => n + need(s.roomTypeId), 0);
                const shutHere = closed
                  .filter((c) => c.date === date)
                  .reduce((n, c) => n + c.units * need(c.roomTypeId), 0);
                return (
                  there.some((s) => f.stayIds.includes(s.id)) &&
                  (f.kind === "stays"
                    ? guests > count
                    : guests <= count && guests + shutHere > count)
                );
              }),
            );
          for (const f of found) {
            short++;
            expect(f.by).toBeGreaterThan(0);
            for (const id of f.stayIds) {
              const solved = f.solvedBy.includes(id);
              if (solved) alone++;
              const rest = stays.filter((s) => s.id !== id);
              expect(lacking(rest, f)).toBe(!solved);
            }
          }
        },
      ),
      { numRuns: 400 },
    );
    expect(short).toBeGreaterThan(100);
    expect(alone).toBeGreaterThan(50);
  });
});
