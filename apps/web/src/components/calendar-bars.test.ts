import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inLanes, shutIn, type Span } from "./calendar-bars";

const night = (n: number): string => new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
const span = (from: number, length: number): Span => ({
  from: night(from),
  to: night(from + length),
});
const overlap = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;

describe("inLanes (spec 06 §6.2)", () => {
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
          for (const a of drawn) {
            expect(a.lane).toBeLessThan(a.of);
            for (const b of drawn)
              if (a !== b && overlap(a.bar, b.bar)) {
                expect(b.lane).not.toBe(a.lane);
                expect(b.of).toBe(a.of);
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
});

describe("shutIn", () => {
  const free = (minStay: number) => ({ rate: 10_000, minStay });
  it("finds the nights between two stays that are fewer than the minimum stay", () => {
    expect([...shutIn([null, free(3), free(3), null, free(3)])]).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });
  it("leaves a gap alone that somebody can book, or part of it", () => {
    expect(shutIn([null, free(2), free(2), null]).size).toBe(0);
    expect(shutIn([null, free(3), free(1), null]).size).toBe(0);
  });
  it("says nothing about nights at the edge of the screen", () => {
    expect(shutIn([free(5), null, free(5)]).size).toBe(0);
    expect(shutIn([free(5), free(5), free(5), null]).size).toBe(0);
    // nobody sells yesterday, so a gap that starts today is one
    expect([...shutIn([free(5), null, free(5)], true)]).toEqual([[0, 1]]);
  });
  it("sees a night nobody may arrive on, whatever the minimum stay", () => {
    expect([...shutIn([null, { rate: 10_000, closedToArrival: true }, null])]).toEqual([[1, 1]]);
  });
});
