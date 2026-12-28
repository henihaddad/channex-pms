import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { dayNumber } from "../shared/local-date.js";
import {
  doubleBookings,
  rankOtherListings,
  type Claim,
  type OtherListing,
} from "./double-bookings.js";
import { byCharacter } from "../shared/text.js";

const TODAY = "2026-12-27";
let hour = 0;
const claim = (id: string, from: string, to: string, o: Partial<Claim> = {}): Claim => ({
  id,
  kind: "booking",
  listingId: "loft",
  from: `2027-01-${from}`,
  to: `2027-01-${to}`,
  at: new Date(Date.UTC(2026, 10, 1, hour++)).toISOString(),
  ...o,
});
const rooms = new Map([
  ["loft", 1],
  ["villa", 1],
  ["up", 1],
  ["down", 1],
  ["double", 3],
]);
const parts = [
  { wholeId: "villa", partId: "up", needs: 1 },
  { wholeId: "villa", partId: "down", needs: 1 },
];
const find = (...claims: Claim[]) => doubleBookings({ today: TODAY, rooms, parts, claims });

describe("double bookings", () => {
  it("finds two guests for the same nights, and who came last", () => {
    const [d, ...rest] = find(claim("ana", "05", "09"), claim("ben", "07", "12"));
    expect(rest).toEqual([]);
    expect(d).toMatchObject({
      listingId: "loft",
      from: "2027-01-07",
      to: "2027-01-09",
      missing: 1,
      tooMany: ["ben"],
    });
    expect(d!.claims.map((c) => c.id)).toEqual(["ana", "ben"]);
  });

  it("has nothing against a departure and an arrival on the same day", () => {
    expect(find(claim("ana", "05", "09"), claim("ben", "09", "12"))).toEqual([]);
  });

  it("is one problem when one stay is in the way of two, and two when two are in the way of one", () => {
    const one = find(claim("a", "02", "04"), claim("b", "04", "06"), claim("long", "01", "09"));
    expect(one.map((d) => [d.from, d.to, d.tooMany])).toEqual([
      ["2027-01-02", "2027-01-06", ["long"]],
    ]);
    expect(one[0]!.claims).toHaveLength(3);
    const two = find(claim("long", "01", "09"), claim("a", "02", "04"), claim("b", "04", "06"));
    expect(two.map((d) => d.tooMany)).toEqual([["a"], ["b"]]);
  });

  it("asks the last ones to move when there are several rooms", () => {
    const four = ["a", "b", "c", "d"].map((x) => claim(x, "05", "09", { listingId: "double" }));
    expect(find(...four.slice(0, 3))).toEqual([]);
    expect(find(...four)[0]).toMatchObject({ missing: 1, tooMany: ["d"] });
  });

  it("sees a stay in the whole and a stay in a part", () => {
    const up = claim("ana", "05", "09", { listingId: "up" });
    const villa = claim("family", "06", "12", { listingId: "villa" });
    const [d, ...rest] = find(up, villa);
    expect(rest).toEqual([]);
    expect(d!.claims.map((c) => c.id)).toEqual(["ana", "family"]);
    expect(d!.tooMany).toEqual(["family"]);
    // both parts are taken: still one problem, with everybody in it
    const down = claim("ben", "06", "08", { listingId: "down" });
    const both = find(down, { ...up, from: villa.from }, { ...villa, at: "2027-01-01" });
    expect(both).toHaveLength(1);
    expect(both[0]!.claims.map((c) => c.id).sort(byCharacter)).toEqual(["ana", "ben", "family"]);
  });

  it("says two stays in the whole once, where they were booked", () => {
    const two = [claim("a", "05", "09"), claim("b", "05", "09")].map((c) => ({
      ...c,
      listingId: "villa",
    }));
    const found = find(...two);
    expect(found).toHaveLength(1);
    expect(found[0]!.listingId).toBe("villa");
  });

  it("knows the difference between a booking on closed nights and closing booked nights", () => {
    const block = { kind: "block" as const };
    expect(find(claim("owner", "05", "09", block), claim("ana", "07", "12"))).toHaveLength(1);
    expect(find(claim("ana", "07", "12"), claim("owner", "05", "09", block))).toEqual([]);
    expect(find(claim("x", "05", "09", block), claim("y", "05", "09", block))).toEqual([]);
  });

  it("does not bring up nights that are over", () => {
    const old = [
      claim("a", "05", "09", { from: "2026-12-20", to: "2026-12-26" }),
      claim("b", "05", "09", { from: "2026-12-24", to: "2026-12-30" }),
    ];
    expect(find(...old)).toEqual([]);
    expect(find({ ...old[0]!, to: "2026-12-28" }, old[1]!)).toHaveLength(1);
  });

  it("keeps the same key while the same parties want the same nights", () => {
    const [ana, ben] = [claim("ana", "05", "09"), claim("ben", "07", "12")];
    const key = find(ana, ben)[0]!.key;
    expect(find(ben, ana)[0]!.key).toBe(key);
    expect(find(ana, ben, claim("cleo", "20", "22"))[0]!.key).toBe(key);
  });

  it("finds one exactly when there is a night with too many guests, and moving the last ones helps", () => {
    const some = fc.array(
      fc.record({
        listingId: fc.constantFrom("villa", "up", "down", "double", "loft"),
        start: fc.integer({ min: 1, max: 14 }),
        nights: fc.integer({ min: 1, max: 6 }),
        at: fc.integer({ min: 0, max: 1000 }),
      }),
      { maxLength: 12 },
    );
    const over = (claims: Claim[]) => {
      for (const [id, count] of rooms)
        for (let n = dayNumber("2027-01-01"); n < dayNumber("2027-01-22"); n++) {
          const there = claims.filter(
            (c) =>
              (c.listingId === id ||
                parts.some((p) => p.wholeId === c.listingId && p.partId === id)) &&
              dayNumber(c.from) <= n &&
              dayNumber(c.to) > n,
          );
          if (there.length > count) return true;
        }
      return false;
    };
    fc.assert(
      fc.property(some, (list) => {
        const claims = list.map((s, i) =>
          claim(`c${String(i)}`, "01", "02", {
            listingId: s.listingId,
            from: `2027-01-${String(s.start).padStart(2, "0")}`,
            to: `2027-01-${String(s.start + s.nights).padStart(2, "0")}`,
            at: new Date(s.at * 60_000).toISOString(),
          }),
        );
        const found = find(...claims);
        expect(found.length > 0).toBe(over(claims));
        const moved = new Set(found.flatMap((d) => d.tooMany));
        expect(over(claims.filter((c) => !moved.has(c.id)))).toBe(false);
        expect(new Set(found.map((d) => d.key)).size).toBe(found.length);
      }),
    );
  });
});

describe("another place for a guest", () => {
  const option = (listingId: string, o: Partial<OtherListing> = {}): OtherListing => ({
    listingId,
    propertyId: listingId,
    sleeps: 4,
    near: "same_town",
    priceMinor: 40000,
    currency: "EUR",
    ...o,
  });
  it("is big enough, near, and rather a bit better than worse", () => {
    const ranked = rankOtherListings(
      [
        option("far", { near: "elsewhere" }),
        option("small", { sleeps: 1 }),
        option("cheap", { priceMinor: 20000 }),
        option("dear", { priceMinor: 90000 }),
        option("right", { priceMinor: 45000 }),
        option("unpriced", { priceMinor: null }),
        option("next_door", { near: "same_house", priceMinor: 90000 }),
      ],
      { guests: 2, booked: 6, paidMinor: 41000, currency: "EUR" },
    );
    expect(ranked.map((o) => o.listingId)).toEqual([
      "next_door",
      "right",
      "cheap",
      "dear",
      "unpriced",
      "far",
    ]);
  });
  it("is as big as what they booked, when nobody said how many they are", () => {
    const ranked = rankOtherListings(
      [
        option("double", { sleeps: 2 }),
        option("flat", { sleeps: 5 }),
        option("villa", { sleeps: 8, near: "elsewhere" }),
        option("house", { sleeps: 12, near: "elsewhere", priceMinor: 90000 }),
      ],
      { guests: null, booked: 8, paidMinor: null, currency: "" },
    );
    expect(ranked.map((o) => o.listingId)).toEqual(["villa", "house", "flat", "double"]);
  });
});
