import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { listWords, nightsWords, stretches } from "./nights";

const iso = (day: number) => new Date(Date.UTC(2026, 11, 1 + day)).toISOString().slice(0, 10);

describe("nights in words", () => {
  it("joins consecutive nights and loses none", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 60 }), { maxLength: 25 }), (days) => {
        const sorted = [...days].sort((a, b) => a - b);
        const ranges = stretches(sorted.map(iso));
        const back = ranges.flatMap((r) => {
          const n = (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000;
          return Array.from({ length: n + 1 }, (_, i) =>
            new Date(Date.parse(r.from) + i * 86_400_000).toISOString().slice(0, 10),
          );
        });
        expect(back).toEqual(sorted.map(iso));
        // two ranges never touch: they would be one
        for (const [i, r] of ranges.entries())
          if (i > 0)
            expect(Date.parse(r.from) - Date.parse(ranges[i - 1]!.to)).toBeGreaterThan(864e5);
      }),
    );
  });
  it("writes one night, a range and a list", () => {
    expect(nightsWords({ from: "2027-01-02", to: "2027-01-02" }, "en")).toBe("Sat 2 Jan");
    // no short month with a full stop of its own at the end of a sentence
    expect(nightsWords({ from: "2027-01-02", to: "2027-01-02" }, "fr")).toBe("sam. 2 janvier");
    expect(nightsWords({ from: "2027-05-01", to: "2027-05-01" }, "fr")).toBe("sam. 1 mai");
    expect(nightsWords({ from: "2026-12-31", to: "2027-01-01" }, "en")).toBe(
      "Thu 31 Dec – Fri 1 Jan",
    );
    expect(nightsWords({ from: "2027-01-01", to: "2027-01-02" }, "en")).toMatch(
      /^Fri 1( Jan)? – Sat 2 Jan$/,
    );
    expect(listWords(["Ana", "Tom", "Luis"], "en")).toBe("Ana, Tom and Luis");
    expect(listWords(["Ana", "Tom"], "fr")).toBe("Ana et Tom");
  });
});
