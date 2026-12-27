import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import { priceStayChange, stayFixed } from "./stay-change.js";

const rates = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe("priceStayChange", () => {
  const before = { "2026-10-04": 10000, "2026-10-05": 12000 };

  it("keeps the agreed nights and charges today's price for the added one", () => {
    expect(
      priceStayChange({
        before,
        from: "2026-10-04",
        to: "2026-10-07",
        rates: rates({ "2026-10-04": 20000, "2026-10-05": 20000, "2026-10-06": 15000 }),
      }),
    ).toEqual({
      nightly: { "2026-10-04": 10000, "2026-10-05": 12000, "2026-10-06": 15000 },
      totalMinor: 37000,
      unpriced: [],
      kept: 2,
      added: 1,
    });
  });

  it("drops the night the guest gives up", () => {
    const r = priceStayChange({ before, from: "2026-10-05", to: "2026-10-06", rates: rates({}) });
    expect(r).toMatchObject({ totalMinor: 12000, kept: 1, added: 0, unpriced: [] });
  });

  it("names a night without a price and gives it the stay's average", () => {
    const r = priceStayChange({ before, from: "2026-10-04", to: "2026-10-07", rates: rates({}) });
    expect(r.unpriced).toEqual(["2026-10-06"]);
    expect(r.nightly["2026-10-06"]).toBe(11000);
  });

  it("prices every night exactly once, whatever the dates (property)", () => {
    const start = LocalDate.parse("2026-01-01");
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 100, max: 90000 }),
        (a, n, b, m, price) => {
          const held: Record<string, number> = {};
          for (let i = 0; i < n; i++) held[start.plusDays(a + i).toString()] = price;
          const all = new Map<string, number>();
          for (let i = 0; i < 100; i++) all.set(start.plusDays(i).toString(), price + 100);
          const r = priceStayChange({
            before: held,
            from: start.plusDays(b).toString(),
            to: start.plusDays(b + m).toString(),
            rates: all,
          });
          expect(Object.keys(r.nightly)).toHaveLength(m);
          expect(r.kept + r.added).toBe(m);
          expect(r.totalMinor).toBe(r.kept * price + r.added * (price + 100));
          expect(r.unpriced).toEqual([]);
        },
      ),
    );
  });
});

describe("stayFixed", () => {
  const stay = {
    direct: true,
    status: "new",
    state: "expected" as const,
    rooms: 1,
    mapped: true,
    from: "2026-10-04",
    newFrom: "2026-10-05",
  };
  it("lets a direct stay move", () => {
    expect(stayFixed(stay)).toBeNull();
  });
  it("leaves a channel's booking to the channel", () => {
    expect(stayFixed({ ...stay, direct: false })).toBe("channel");
  });
  it("lets a guest in the house extend, but not arrive on another day", () => {
    expect(stayFixed({ ...stay, state: "checked_in" })).toBe("arrived");
    expect(stayFixed({ ...stay, state: "checked_in", newFrom: "2026-10-04" })).toBeNull();
  });
  it("does not change a stay that is over or cancelled", () => {
    expect(stayFixed({ ...stay, state: "checked_out" })).toBe("over");
    expect(stayFixed({ ...stay, state: "no_show" })).toBe("over");
    expect(stayFixed({ ...stay, status: "cancelled" })).toBe("cancelled");
  });
});
