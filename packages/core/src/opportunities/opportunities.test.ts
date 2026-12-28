import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { RateCell, RestrictionValues } from "../inventory/index.js";
import { checkSellable } from "../operations/staff-booking.js";
import { LocalDate } from "../shared/local-date.js";
import {
  bookableNights,
  discountCells,
  findOpportunities,
  opportunityCards,
  type OpenRun,
  type Opportunity,
  type OpportunityFacts,
  type PlanNight,
} from "./index.js";
import { byCharacter } from "../shared/text.js";

const TODAY = "2026-06-01";
const at = { propertyId: "p1", listing: "Loft", currency: "EUR" };
const day = (n: number) => LocalDate.parse(TODAY).plusDays(n).toString();
const nights = (values: RestrictionValues[], from = 0): PlanNight[] =>
  values.map((v, i) => ({ date: day(from + i), values: v }));
const facts = (over: Partial<OpportunityFacts> = {}): OpportunityFacts => ({
  today: TODAY,
  runs: [],
  closed: [],
  unpriced: [],
  occupancy: [],
  smart: [],
  due: [],
  reviews: [],
  channels: [],
  noGuide: [],
  ...over,
});
const only = (f: Partial<OpportunityFacts>): Opportunity => {
  const list = findOpportunities(facts(f));
  expect(list).toHaveLength(1);
  return list[0]!;
};
const run = (...plans: PlanNight[][]): OpenRun => ({
  ...at,
  roomTypeId: "r1",
  plans: plans.map((n, i) => ({ ratePlanId: `plan${String(i + 1)}`, nights: n })),
});

/** The same question asked of the check every booking goes through. */
function sellableNights(list: readonly PlanNight[]): Set<string> {
  const out = new Set<string>();
  const rateCells: RateCell[] = list.map((n) => ({ ratePlanId: "x", ...n }));
  const availability = new Map(list.map((n) => [n.date, 1]));
  for (let a = 0; a < list.length; a++)
    for (let d = a + 1; d <= list.length; d++) {
      const check = checkSellable({
        arrivalDate: list[a]!.date,
        departureDate: LocalDate.parse(list[d - 1]!.date)
          .plusDays(1)
          .toString(),
        rateCells,
        availability,
      });
      if (check.ok) for (const n of list.slice(a, d)) out.add(n.date);
    }
  return out;
}

const anyValues: fc.Arbitrary<RestrictionValues> = fc.record(
  {
    rate: fc.integer({ min: 1, max: 50_000 }),
    minStay: fc.integer({ min: 1, max: 7 }),
    minStayArrival: fc.integer({ min: 1, max: 7 }),
    minStayThrough: fc.integer({ min: 1, max: 7 }),
    maxStay: fc.integer({ min: 1, max: 10 }),
    closedToArrival: fc.boolean(),
    closedToDeparture: fc.boolean(),
    stopSell: fc.boolean(),
  },
  { requiredKeys: [] },
);
const anyRun = fc
  .integer({ min: 1, max: 8 })
  .chain((n) =>
    fc.array(fc.array(anyValues, { minLength: n, maxLength: n }), { minLength: 1, maxLength: 3 }),
  );

describe("nights no stay can reach", () => {
  it("agrees with the check every booking goes through", () => {
    fc.assert(
      fc.property(fc.array(anyValues, { maxLength: 8 }), (values) => {
        const list = nights(values);
        expect([...bookableNights(list)].sort(byCharacter)).toEqual(
          [...sellableNights(list)].sort(byCharacter),
        );
      }),
      { numRuns: 300 },
    );
  });

  it("finds two free nights behind a three-night minimum, and says what they ask", () => {
    const o = only({
      runs: [
        run(
          nights(
            [
              { rate: 9_000, minStay: 3 },
              { rate: 11_000, minStay: 3 },
            ],
            4,
          ),
        ),
      ],
    });
    expect(o).toMatchObject({
      kind: "blocked_nights",
      group: "nights",
      valueMinor: 20_000,
      value: "asking",
      by: day(4),
      detail: { nights: 2, from: day(4), to: day(5), minStay: 3 },
      frees: { roomTypeId: "r1", dates: [day(4), day(5)] },
    });
    expect(o.fix).toEqual({
      type: "cells",
      cells: [
        { ratePlanId: "plan1", date: day(4), values: { minStay: 2 } },
        { ratePlanId: "plan1", date: day(5), values: { minStay: 2 } },
      ],
    });
  });

  it("stays quiet when any plan would take the booking", () => {
    const strict = nights([{ rate: 9_000, minStay: 5 }]);
    const flexible = nights([{ rate: 12_000, minStay: 1 }]);
    expect(findOpportunities(facts({ runs: [run(strict, flexible)] }))).toEqual([]);
    // nothing to sell without a price, and a closed night is the other kind
    expect(findOpportunities(facts({ runs: [run(nights([{ minStay: 5 }]))] }))).toEqual([]);
    expect(
      findOpportunities(facts({ runs: [run(nights([{ rate: 1, minStay: 5, stopSell: true }]))] })),
    ).toEqual([]);
  });

  it("names the arrival rule when the minimum stay is not what stops the night", () => {
    const o = only({ runs: [run(nights([{ rate: 9_000, closedToArrival: true }]))] });
    expect(o.detail.minStay).toBe(0);
    expect(o.fix).toEqual({
      type: "cells",
      cells: [{ ratePlanId: "plan1", date: day(0), values: { closedToArrival: false } }],
    });
  });

  it("opens every night it promises, touches no other night, and never raises a rule", () => {
    fc.assert(
      fc.property(anyRun, (values) => {
        const before = run(...values.map((v) => nights(v)));
        const [o] = findOpportunities(facts({ runs: [before] }));
        if (!o) return;
        if (o.fix.type !== "cells" || !o.frees) throw new Error("a blocked night has cells");
        const { cells } = o.fix;
        const { dates } = o.frees;
        const after = before.plans.map((p) =>
          p.nights.map((n) => ({
            date: n.date,
            values: {
              ...n.values,
              ...cells.find((c) => c.ratePlanId === p.ratePlanId && c.date === n.date)?.values,
            },
          })),
        );
        const open = new Set(after.flatMap((n) => [...sellableNights(n)]));
        for (const d of dates) expect(open.has(d)).toBe(true);
        for (const c of cells) {
          expect(dates).toContain(c.date);
          const was = before.plans.find((p) => p.ratePlanId === c.ratePlanId)!;
          const old = was.nights.find((n) => n.date === c.date)!.values;
          expect(c.values.rate).toBeUndefined();
          if (c.values.minStay !== undefined) expect(c.values.minStay).toBeLessThan(old.minStay!);
          if (c.values.maxStay !== undefined)
            expect(c.values.maxStay).toBeGreaterThan(old.maxStay!);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("the rest of the list", () => {
  it("reopens nights closed by a slip, and leaves a season off alone", () => {
    const closed = { ...at, roomTypeId: "r1", ratePlanIds: ["a", "b"], from: day(3), to: day(4) };
    const o = only({ closed: [{ ...closed, nights: 2, askingMinor: 18_000 }] });
    expect(o).toMatchObject({ kind: "closed_nights", valueMinor: 18_000, by: day(3) });
    expect(o.fix).toMatchObject({ type: "cells" });
    expect(o.fix.type === "cells" && o.fix.cells).toHaveLength(4);
    // the same slip tomorrow, one night shorter, is still the same line
    const tomorrow = only({
      closed: [{ ...closed, from: day(4), nights: 1, askingMinor: 9_000 }],
    });
    expect(tomorrow.key).toBe(o.key);
    expect(
      findOpportunities(facts({ closed: [{ ...closed, nights: 60, askingMinor: 1 }] })),
    ).toEqual([]);
  });

  it("values smart prices by the difference over the open nights, and never below nothing", () => {
    const smart = { ...at, ratePlanId: "a", nights: 40, openNights: 20 };
    expect(
      only({ smart: [{ ...smart, nowAverageMinor: 10_000, rulesAverageMinor: 10_650 }] }),
    ).toMatchObject({ kind: "smart_prices", valueMinor: 13_000, value: "increase" });
    expect(
      only({ smart: [{ ...smart, nowAverageMinor: 10_000, rulesAverageMinor: 9_000 }] }),
    ).toMatchObject({ valueMinor: null, value: null });
  });

  it("points at a listing that sells far less than the others, not at an average one", () => {
    const listing = (id: string, booked: number, over = {}) => ({
      ...at,
      propertyId: id,
      booked,
      open: 30 - booked,
      openAverageMinor: 10_000,
      ratePlanIds: [id],
      smartPricing: false,
      ...over,
    });
    const occupancy = [listing("slow", 6), listing("b", 18), listing("c", 21), listing("d", 24)];
    const o = only({ occupancy });
    // the others sell 21 of 30: 15 nights behind, at this listing's own price
    expect(o).toMatchObject({
      kind: "behind_others",
      propertyId: "slow",
      valueMinor: 150_000,
      detail: { booked: 6, nights: 30, usual: 21, open: 24, off: 10 },
      fix: { type: "discount", ratePlanIds: ["slow"], from: TODAY, to: day(29), offBps: 1_000 },
    });
    expect(findOpportunities(facts({ occupancy: occupancy.slice(0, 3) }))).toEqual([]);
    expect(
      findOpportunities(
        facts({ occupancy: [listing("slow", 6, { smartPricing: true }), ...occupancy.slice(1)] }),
      ),
    ).toEqual([]);
  });

  it("puts a listing's unpaid arrivals on one line", () => {
    const due = [
      { ...at, bookingId: "b2", arrival: day(5), dueMinor: 20_000 },
      { ...at, bookingId: "b1", arrival: day(2), dueMinor: 5_000 },
    ];
    expect(only({ due })).toMatchObject({
      kind: "balance_due",
      valueMinor: 25_000,
      by: day(2),
      detail: { bookings: 2, arrival: day(2) },
      fix: { type: "link", href: "/reservations?view=balance_due&propertyId=p1" },
    });
    expect(only({ due: due.slice(1) }).fix).toEqual({ type: "link", href: "/reservations/b1" });
  });

  it("names the channel that sells the other listings and is missing here", () => {
    const listing = (id: string, connected: string[], bookings: Record<string, number>) => ({
      ...at,
      propertyId: id,
      connected,
      bookings,
    });
    const o = only({
      channels: [
        listing("a", ["airbnb", "booking_com"], { airbnb: 30, booking_com: 20 }),
        listing("b", ["airbnb", "booking_com"], { airbnb: 25, booking_com: 25 }),
        listing("c", ["airbnb"], { airbnb: 40 }),
        listing("d", [], {}),
      ],
    });
    expect(o).toMatchObject({
      kind: "missing_channel",
      propertyId: "c",
      detail: { channel: "booking_com", listings: 2, share: 45 },
    });
  });

  it("ranks money before chores, larger and sooner first, and keeps keys apart", () => {
    const closed = (id: string, from: number, askingMinor: number) => ({
      ...at,
      roomTypeId: id,
      ratePlanIds: ["a"],
      from: day(from),
      to: day(from),
      nights: 1,
      askingMinor,
    });
    const list = findOpportunities(
      facts({
        closed: [closed("far", 90, 20_000), closed("soon", 2, 9_000), closed("big", 90, 40_000)],
        noGuide: [at],
        reviews: [{ ...at, waiting: 2, lowest: 3, closesOn: day(1) }],
      }),
    );
    expect(list.map((o) => (o.frees ? o.frees.roomTypeId : o.kind))).toEqual([
      "big",
      "soon",
      "far",
      "reviews",
      "no_guide",
    ]);
    expect(new Set(list.map((o) => o.key)).size).toBe(list.length);
  });
});

describe("the cards", () => {
  const closed = (propertyId: string, currency: string, from: number, askingMinor: number) => ({
    ...at,
    propertyId,
    listing: propertyId,
    currency,
    roomTypeId: `${propertyId}-room`,
    ratePlanIds: ["a"],
    from: day(from),
    to: day(from),
    nights: 1,
    askingMinor,
  });
  const list = findOpportunities(
    facts({
      closed: [
        closed("Alfama", "EUR", 60, 9_000),
        closed("Lagos", "EUR", 50, 30_000),
        closed("Alfama", "EUR", 50, 8_000),
        closed("Leeds", "GBP", 70, 11_000),
      ],
      due: [{ ...at, bookingId: "b1", arrival: day(1), dueMinor: 90_000 }],
      noGuide: [at],
    }),
  );
  const cards = opportunityCards(list, TODAY);

  it("puts one kind on one card, with a line for each listing and a total for each currency", () => {
    expect(cards.map((c) => [c.kind, c.fixable])).toEqual([
      ["balance_due", false],
      ["closed_nights", true],
      ["no_guide", false],
    ]);
    const nights = cards[1]!;
    expect(nights.totals).toEqual([
      { currency: "EUR", valueMinor: 47_000 },
      { currency: "GBP", valueMinor: 11_000 },
    ]);
    expect(nights.lines.map((l) => [l.listing, l.valueMinor, l.items.length])).toEqual([
      ["Lagos", 30_000, 1],
      ["Alfama", 17_000, 2],
      ["Leeds", 11_000, 1],
    ]);
    // inside a line the days are in the order they come
    expect(nights.lines[1]!.items.map((o) => o.by)).toEqual([day(50), day(60)]);
    expect(nights.by).toBe(day(50));
    expect(cards[2]!).toMatchObject({ totals: [], value: null, by: null });
  });

  it("loses nothing and adds nothing", () => {
    const items = cards.flatMap((c) => c.lines.flatMap((l) => l.items));
    expect(items.map((o) => o.key).sort(byCharacter)).toEqual(
      list.map((o) => o.key).sort(byCharacter),
    );
  });
});

describe("the discount for a slow listing", () => {
  const cell = (rate: number, rates?: Record<number, number>): RateCell => ({
    ratePlanId: "a",
    date: TODAY,
    values: { rate, minStay: 2, ...(rates ? { rates } : {}) },
  });

  it("takes whole units off, each occupancy too, and touches nothing but the price", () => {
    expect(discountCells([cell(13_300, { 1: 12_000, 2: 13_300 })], 1_000, "EUR").cells).toEqual([
      { ratePlanId: "a", date: TODAY, values: { rate: 12_000, rates: { 1: 10_800, 2: 12_000 } } },
    ]);
    expect(discountCells([cell(12_345)], 1_000, "JPY").cells[0]!.values.rate).toBe(11_111);
  });

  it("never raises a price, never gives a night away, and stops at the floor", () => {
    expect(discountCells([cell(10_000), cell(9_000)], 1_000, "EUR", 9_000)).toMatchObject({
      cells: [{ values: { rate: 9_000 } }],
      kept: 1,
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 0, max: 9_000 }),
        fc.constantFrom("EUR", "JPY", "TND"),
        (rate, off, currency) => {
          for (const c of discountCells([cell(rate)], off, currency).cells) {
            expect(c.values.rate).toBeLessThan(rate);
            expect(c.values.rate).toBeGreaterThan(0);
          }
        },
      ),
    );
  });
});
