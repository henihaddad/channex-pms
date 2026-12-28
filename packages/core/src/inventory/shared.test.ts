import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  competingWith,
  familyOf,
  partProblem,
  sharedAvailability,
  takenBy,
  type RoomTypePart,
  type SharedType,
} from "./shared.js";

const part = (wholeId: string, partId: string, units = 1): RoomTypePart => ({
  wholeId,
  partId,
  units,
});
const night = (types: Array<[string, number, number]>, parts: RoomTypePart[]) => {
  const r = sharedAvailability(
    types.map(([id, count, used]) => ({ id, count, used })),
    parts,
  );
  return Object.fromEntries([...r].map(([id, v]) => [id, v.available]));
};

/** A villa sold whole or as two flats; the garden flat again as two rooms. */
const VILLA = [
  part("villa", "upstairs"),
  part("villa", "garden"),
  part("garden", "blue"),
  part("garden", "red"),
];
const HOUSE = (used: Record<string, number> = {}): Array<[string, number, number]> =>
  ["villa", "upstairs", "garden", "blue", "red"].map((id) => [id, 1, used[id] ?? 0]);

describe("one place sold in more than one way", () => {
  it("closes the parts when the whole is sold, and the whole when a part is", () => {
    expect(night(HOUSE(), VILLA)).toEqual({ villa: 1, upstairs: 1, garden: 1, blue: 1, red: 1 });
    expect(night(HOUSE({ villa: 1 }), VILLA)).toEqual({
      villa: 0,
      upstairs: 0,
      garden: 0,
      blue: 0,
      red: 0,
    });
    // one room of the garden flat: the other room and upstairs are still for sale
    expect(night(HOUSE({ blue: 1 }), VILLA)).toEqual({
      villa: 0,
      upstairs: 1,
      garden: 0,
      blue: 0,
      red: 1,
    });
    expect(night(HOUSE({ upstairs: 1 }), VILLA)).toMatchObject({ villa: 0, garden: 1, red: 1 });
  });

  it("counts, for a hotel whose suite is two of its doubles", () => {
    const parts = [part("suite", "double", 2)];
    const hotel = (suites: number, doubles: number) =>
      night(
        [
          ["suite", 2, suites],
          ["double", 5, doubles],
        ],
        parts,
      );
    expect(hotel(0, 0)).toEqual({ suite: 2, double: 5 });
    expect(hotel(1, 0)).toEqual({ suite: 1, double: 3 });
    expect(hotel(0, 3)).toEqual({ suite: 1, double: 2 });
    expect(hotel(0, 4)).toEqual({ suite: 0, double: 1 });
    expect(hotel(2, 1)).toEqual({ suite: 0, double: 0 });
  });

  it("says where more was sold than exists", () => {
    const r = sharedAvailability(
      [
        { id: "villa", count: 1, used: 1 },
        { id: "upstairs", count: 1, used: 1 },
        { id: "garden", count: 1, used: 0 },
      ],
      [part("villa", "upstairs"), part("villa", "garden")],
    );
    expect(r.get("upstairs")).toEqual({ available: 0, taken: 0, overbookedBy: 1 });
    expect(r.get("garden")).toEqual({ available: 0, taken: 1, overbookedBy: 0 });
  });

  it("knows who is affected and who stands in the way", () => {
    const parts = [...VILLA, part("annex", "studio")];
    expect(familyOf(parts, "blue").sort()).toEqual(["blue", "garden", "red", "upstairs", "villa"]);
    expect(familyOf(parts, "elsewhere")).toEqual(["elsewhere"]);
    expect(Object.fromEntries(takenBy(parts, "villa"))).toEqual({
      villa: 1,
      upstairs: 1,
      garden: 1,
      blue: 1,
      red: 1,
    });
    // the red room does not stand in the way of the blue one, although one sale can close both
    expect(competingWith(parts, "blue").sort()).toEqual(["garden", "villa"]);
    expect(competingWith(parts, "studio")).toEqual(["annex"]);
  });

  it("refuses what could never be sold", () => {
    const counts = new Map([
      ["villa", 1],
      ["upstairs", 1],
      ["garden", 1],
      ["blue", 1],
      ["red", 1],
      ["estate", 1],
    ]);
    const why = (whole: string, of: string, units = 1) =>
      partProblem(VILLA, part(whole, of, units), counts);
    expect(why("villa", "villa")).toBe("itself");
    expect(why("villa", "garden")).toBe("already");
    expect(why("blue", "villa")).toBe("circle");
    expect(why("villa", "blue")).toBe("never"); // the garden flat already takes the blue room
    expect(why("estate", "villa")).toBeNull();
    expect(why("estate", "villa", 2)).toBe("never");
  });

  /** Random houses: a type is only ever made of types that come after it, so there is no circle. */
  const house = fc
    .record({
      counts: fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 6 }),
      links: fc.array(
        fc.record({ a: fc.nat(5), b: fc.nat(5), units: fc.integer({ min: 1, max: 2 }) }),
        { minLength: 1, maxLength: 7 },
      ),
      used: fc.array(fc.constantFrom(0, 0, 0, 0, 1, 1, 2, 3), { minLength: 6, maxLength: 6 }),
    })
    .map(({ counts, links, used }) => {
      const types: SharedType[] = counts.map((count, i) => ({
        id: `t${String(i)}`,
        count,
        used: used[i]!,
      }));
      const parts = new Map<string, RoomTypePart>();
      for (const l of links) {
        const [whole, of] = [Math.min(l.a, l.b), Math.max(l.a, l.b)];
        if (whole !== of && of < types.length)
          parts.set(
            `${String(whole)}>${String(of)}`,
            part(`t${String(whole)}`, `t${String(of)}`, l.units),
          );
      }
      return { types, parts: [...parts.values()] };
    });

  /** The same question asked the slow way: sell one after the other, handing out real units. */
  const sell = (left: Map<string, number>, id: string, parts: readonly RoomTypePart[]): boolean => {
    left.set(id, left.get(id)! - 1);
    let fits = left.get(id)! >= 0;
    for (const p of parts)
      if (p.wholeId === id)
        for (let i = 0; i < p.units; i++) fits = sell(left, p.partId, parts) && fits;
    return fits;
  };

  it("never sells anything twice, and never keeps anything back", () => {
    let linkedAndFree = 0;
    fc.assert(
      fc.property(house, ({ types, parts }) => {
        const free = sharedAvailability(types, parts);
        const left = new Map(types.map((t) => [t.id, t.count]));
        for (const t of types) for (let i = 0; i < t.used; i++) sell(left, t.id, parts);
        for (const t of types) {
          const f = free.get(t.id)!;
          expect(f.overbookedBy).toBe(Math.max(0, -left.get(t.id)!));
          // a room that is not for sale is sold, or gone with something it shares rooms with
          expect(f.taken).toBeGreaterThanOrEqual(0);
          expect(f.available + f.taken).toBe(Math.max(0, t.count - t.used));
          const after = new Map([...left].map(([id, n]) => [id, Math.max(0, n)]));
          for (let i = 0; i < f.available; i++) expect(sell(after, t.id, parts)).toBe(true);
          expect(sell(after, t.id, parts)).toBe(false);
          if (f.available > 0 && parts.some((p) => p.wholeId === t.id)) linkedAndFree++;
        }
      }),
      { numRuns: 500 },
    );
    expect(linkedAndFree).toBeGreaterThan(50);
  });

  it("changes nothing for a type that shares nothing", () => {
    fc.assert(
      fc.property(house, ({ types }) => {
        for (const [id, f] of sharedAvailability(types, [])) {
          const t = types.find((x) => x.id === id)!;
          expect(f).toMatchObject({ available: Math.max(0, t.count - t.used), taken: 0 });
        }
      }),
    );
  });

  it("only touches the family, and a sale never opens a night", () => {
    fc.assert(
      fc.property(house, fc.nat(5), ({ types, parts }, pick) => {
        const sold = types[pick % types.length]!;
        const before = sharedAvailability(types, parts);
        const after = sharedAvailability(
          types.map((t) => (t === sold ? { ...t, used: t.used + 1 } : t)),
          parts,
        );
        const competing = new Set([sold.id, ...competingWith(parts, sold.id)]);
        for (const t of types) {
          expect(after.get(t.id)!.available).toBeLessThanOrEqual(before.get(t.id)!.available);
          if (!competing.has(t.id)) expect(after.get(t.id)).toEqual(before.get(t.id));
        }
      }),
      { numRuns: 300 },
    );
  });
});
