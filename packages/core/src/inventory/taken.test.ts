import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PlacedStay } from "./clash.js";
import { oneNight } from "./shared-fixtures.js";
import { competingWith, type RoomTypePart } from "./shared.js";
import { takenRuns, type NightLeft } from "./taken.js";

const day = (n: number): string => `2027-06-${String(n).padStart(2, "0")}`;
const nights = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, i) => day(from + i));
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
const DAYS = 20;

/** The calendar as the recount writes it, for days 1 to `DAYS`. */
function calendar(
  types: ReadonlyArray<{ id: string; count: number }>,
  parts: readonly RoomTypePart[],
  stays: readonly PlacedStay[],
): NightLeft[] {
  return nights(1, DAYS + 1).flatMap((date) => {
    const left = oneNight(
      types.map((t) => ({
        ...t,
        used: stays.filter((s) => s.roomTypeId === t.id && s.nights.includes(date)).length,
      })),
      parts,
    );
    return types.map((t) => {
      const n = left.get(t.id)!;
      return { roomTypeId: t.id, date, taken: n.taken, overbooked: n.overbookedBy };
    });
  });
}

const HOUSE = ["villa", "upstairs", "garden"].map((id) => ({ id, count: 1 }));
const VILLA = [part("villa", "upstairs"), part("villa", "garden")];

describe("takenRuns (spec 06 §6.2a)", () => {
  const runs = (id: string, stays: PlacedStay[]) =>
    takenRuns({ id, parts: VILLA, stays, nights: calendar(HOUSE, VILLA, stays) });

  it("shows a stay in the villa on both of its flats, and not on the villa itself", () => {
    const stays = [stay("ana", "villa", 3, 6)];
    const ana = { from: day(3), to: day(6), by: ["ana"] };
    expect(runs("upstairs", stays)).toEqual([ana]);
    expect(runs("garden", stays)).toEqual([ana]);
    expect(runs("villa", stays)).toEqual([]);
  });

  it("keeps guests who follow each other apart, and joins those who overlap", () => {
    expect(runs("villa", [stay("ana", "upstairs", 3, 6), stay("tom", "upstairs", 6, 8)])).toEqual([
      { from: day(3), to: day(6), by: ["ana"] },
      { from: day(6), to: day(8), by: ["tom"] },
    ]);
    expect(runs("villa", [stay("ana", "upstairs", 3, 6), stay("eva", "garden", 5, 9)])).toEqual([
      { from: day(3), to: day(9), by: ["ana", "eva"] },
    ]);
  });

  it("shows the other guest of a double booking, over all of their nights", () => {
    expect(runs("villa", [stay("tom", "villa", 4, 6), stay("ana", "upstairs", 2, 7)])).toEqual([
      { from: day(2), to: day(7), by: ["ana"] },
    ]);
  });

  it("leaves out a neighbour who takes nothing away", () => {
    // the suite needs one of two twin rooms: the first guest there leaves it open, the second does not
    const types = [
      { id: "suite", count: 1 },
      { id: "twin", count: 2 },
    ];
    const parts = [part("suite", "twin")];
    const one = [stay("ana", "twin", 3, 8)];
    const two = [...one, stay("tom", "twin", 5, 6)];
    const of = (stays: PlacedStay[]) =>
      takenRuns({ id: "suite", parts, stays, nights: calendar(types, parts, stays) });
    expect(of(one)).toEqual([]);
    expect(of(two)).toEqual([{ from: day(5), to: day(6), by: ["ana", "tom"] }]);
    expect(of([...one, stay("eva", "suite", 3, 8)])).toEqual([]);
  });

  it("covers exactly the nights others took or a double booking falls on", () => {
    const seen = { runs: 0, clashes: 0, quiet: 0 };
    const types = [
      { id: "villa", count: 1 },
      { id: "flat", count: 1 },
      { id: "twin", count: 3 },
    ];
    const parts = [part("villa", "flat"), part("villa", "twin", 2)];
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.constantFrom("villa", "flat", "twin"),
            fc.integer({ min: 1, max: DAYS - 6 }),
            fc.integer({ min: 1, max: 6 }),
          ),
          { maxLength: 8 },
        ),
        fc.constantFrom("villa", "flat", "twin"),
        (raw, id) => {
          const stays = raw.map(([type, from, length], i) =>
            stay(`${type}-${String(i)}`, type, from, from + length),
          );
          const left = calendar(types, parts, stays);
          const found = takenRuns({ id, parts, stays, nights: left });
          const rivals = competingWith(parts, id);
          const mine = id === "villa" ? ["villa", "flat", "twin"] : [id];
          for (const date of nights(1, DAYS + 1)) {
            const there = stays.filter((s) => s.nights.includes(date));
            const others = there.filter((s) => rivals.includes(s.roomTypeId)).map((s) => s.id);
            const taken = left.some((n) => n.roomTypeId === id && n.date === date && n.taken > 0);
            const clash =
              there.some((s) => s.roomTypeId === id) &&
              left.some((n) => mine.includes(n.roomTypeId) && n.date === date && n.overbooked > 0);
            const run = found.filter((r) => r.from <= date && date < r.to);
            expect(run).toHaveLength(others.length > 0 && (taken || clash) ? 1 : 0);
            if (run[0]) {
              expect(run[0].by).toEqual(expect.arrayContaining(others));
              seen.runs += 1;
              if (clash) seen.clashes += 1;
            } else if (others.length > 0) seen.quiet += 1;
          }
          expect(new Set(found.flatMap((r) => r.by)).size).toBeLessThanOrEqual(stays.length);
        },
      ),
      { numRuns: 300 },
    );
    expect(seen.runs).toBeGreaterThan(200);
    expect(seen.clashes).toBeGreaterThan(40);
    expect(seen.quiet).toBeGreaterThan(40);
  });
});
