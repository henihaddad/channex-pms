import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { availableOn, combineProblem, connectedListings, type Part } from "./combined.js";
import { byCharacter } from "../shared/text.js";

const rooms = new Map([
  ["villa", 1],
  ["up", 1],
  ["down", 1],
  ["suite", 2],
  ["double", 4],
  ["barn", 1],
]);
const parts: Part[] = [
  { wholeId: "villa", partId: "up", needs: 1 },
  { wholeId: "villa", partId: "down", needs: 1 },
  { wholeId: "suite", partId: "double", needs: 2 },
];
const left = (id: string, taken: Record<string, number>, p = parts) =>
  availableOn(id, rooms, p, (x) => taken[x] ?? 0);

describe("combined listings", () => {
  it("a stay in the whole takes its parts, a stay in a part takes the whole", () => {
    expect(left("villa", {}).available).toBe(1);
    expect(left("up", { villa: 1 })).toEqual({ available: 0, overbookedBy: 0 });
    expect(left("villa", { up: 1 }).available).toBe(0);
    expect(left("down", { up: 1 }).available).toBe(1);
    expect(left("barn", { villa: 1 }).available).toBe(1);
  });

  it("counts rooms when a suite is made of several of the same kind", () => {
    expect(left("suite", {}).available).toBe(2);
    expect(left("suite", { double: 1 }).available).toBe(1);
    expect(left("double", { suite: 1 }).available).toBe(2);
    expect(left("suite", { double: 1, suite: 1 }).available).toBe(0);
    expect(left("double", { double: 1, suite: 1 }).available).toBe(1);
  });

  it("sees who has no bed", () => {
    expect(left("up", { up: 1, villa: 1 })).toEqual({ available: 0, overbookedBy: 1 });
  });

  it("knows whose availability moves together", () => {
    expect(connectedListings("villa", parts).sort(byCharacter)).toEqual(["down", "up", "villa"]);
    expect(connectedListings("up", parts).sort(byCharacter)).toEqual(["up", "villa"]);
    expect(connectedListings("barn", parts)).toEqual(["barn"]);
    // the ground floor is also sold with the barn: a stay in the villa closes that too
    const more = [
      ...parts,
      { wholeId: "farm", partId: "down", needs: 1 },
      { wholeId: "farm", partId: "barn", needs: 1 },
    ];
    expect(connectedListings("villa", more).sort(byCharacter)).toEqual([
      "down",
      "farm",
      "up",
      "villa",
    ]);
    expect(connectedListings("barn", more).sort(byCharacter)).toEqual(["barn", "farm"]);
  });

  it("refuses combinations that make no sense", () => {
    const p = (partId: string, needs = 1) => ({ partId, needs });
    expect(combineProblem("barn", [], parts, rooms)).toBe("nothing");
    expect(combineProblem("barn", [p("barn")], parts, rooms)).toBe("itself");
    expect(combineProblem("barn", [p("up"), p("up")], parts, rooms)).toBe("twice");
    expect(combineProblem("up", [p("barn")], parts, rooms)).toBe("nested");
    expect(combineProblem("barn", [p("villa")], parts, rooms)).toBe("nested");
    expect(combineProblem("barn", [p("double", 5)], parts, rooms)).toBe("too_many");
    expect(combineProblem("barn", [p("up"), p("double", 2)], parts, rooms)).toBeNull();
  });

  it("never offers a bed that is taken, whatever is booked in whatever order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("villa", "up", "down", "suite", "double"), { maxLength: 30 }),
        (wanted) => {
          const taken: Record<string, number> = {};
          for (const id of wanted)
            if (left(id, taken).available > 0) taken[id] = (taken[id] ?? 0) + 1;
          // beds really used, counted from the ground up
          const used = (id: string) =>
            (taken[id] ?? 0) +
            parts.reduce(
              (n, p) => (p.partId === id ? n + (taken[p.wholeId] ?? 0) * p.needs : n),
              0,
            );
          for (const [id, count] of rooms) expect(used(id)).toBeLessThanOrEqual(count);
          // and it sells everything there is: nothing is refused while there is room for it
          for (const [id, count] of rooms)
            expect(left(id, taken).available > 0).toBe(
              parts.some((p) => p.wholeId === id)
                ? used(id) < count &&
                    parts.every(
                      (p) => p.wholeId !== id || used(p.partId) + p.needs <= rooms.get(p.partId)!,
                    )
                : used(id) < count,
            );
        },
      ),
    );
  });

  it("is INV-2 when nothing is combined", () => {
    fc.assert(
      fc.property(fc.nat(6), (n) => {
        expect(left("double", { double: n }, [])).toEqual({
          available: Math.max(0, 4 - n),
          overbookedBy: Math.max(0, n - 4),
        });
      }),
    );
  });
});
