import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import { checkSellable } from "../operations/staff-booking.js";
import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import type { PricingRule, RuleCondition } from "../pricing/rules.js";
import {
  channelOpportunities,
  coveredByRules,
  crowdAround,
  extendOpportunities,
  groupOpportunities,
  hiddenUntil,
  lateStayOf,
  nightOpportunities,
  nightTotals,
  opportunityVersion,
  sameNightsLastYear,
  stayOnMessage,
  stayFits,
  stillSells,
  weekendOpportunity,
  type ChannelListing,
  type NightEvidence,
  type Opportunity,
  type PlanNight,
  type RoomNights,
} from "./index.js";

const TODAY = LocalDate.parse("2026-10-01");
const dates = (n: number) => Array.from({ length: n }, (_, i) => TODAY.plusDays(i).toString());
const night = (values: RestrictionValues, over: Partial<PlanNight> = {}): PlanNight => ({
  values,
  settled: false,
  noted: false,
  ...over,
});
/** `x` is sold, a number is the price of a free night. */
const room = (
  nights: ReadonlyArray<PlanNight | "x">,
  over: Partial<RoomNights> & { floor?: number; ceiling?: number } = {},
): RoomNights => {
  const { floor = null, ceiling = null, ...rest } = over;
  return {
    propertyId: "p1",
    roomTypeId: "rt1",
    currency: "EUR",
    roundTo: 100,
    dates: dates(nights.length),
    available: nights.map((n) => (n === "x" ? 0 : 1)),
    plans: [
      {
        ratePlanId: "main",
        floorMinor: floor,
        ceilingMinor: ceiling,
        nights: nights.map((n) => (n === "x" ? night({ rate: 10_000 }) : n)),
      },
    ],
    ...rest,
  };
};
const evidence = (over: Partial<NightEvidence> = {}): NightEvidence => ({
  chance: () => null,
  lateStay: null,
  lastYear: () => null,
  crowd: () => null,
  decided: () => false,
  rules: { handled: new Set(), gapsUpTo: 0 },
  ...over,
});
/** Everything off except what a test looks at. */
const only = (...kinds: Array<"soon" | "low_price" | "busy" | "late_stay">) =>
  new Set((["soon", "low_price", "busy", "late_stay"] as const).filter((k) => !kinds.includes(k)));
const n = (rate: number, over: RestrictionValues = {}) => night({ rate, ...over });
const apply = (r: RoomNights, changes: readonly RateCell[]): RoomNights => ({
  ...r,
  plans: r.plans.map((p) => ({
    ...p,
    nights: p.nights.map((x, i) => {
      const c = changes.find((k) => k.ratePlanId === p.ratePlanId && k.date === r.dates[i]);
      return x && c ? { ...x, values: { ...x.values, ...c.values } } : x;
    }),
  })),
});

describe("stillSells", () => {
  it("answers from what sold later than that and what never sold", () => {
    // 100 nights: 20 sold at least ten days ahead, 40 in the last ten days, 40 never
    const chance = stillSells({
      soldByLead: new Map([
        [30, 20],
        [5, 30],
        [1, 10],
      ]),
      unsold: 40,
    });
    expect(chance(60)).toBe(60);
    expect(chance(10)).toBe(50); // 40 of the 80 still free
    expect(chance(3)).toBe(20); // 10 of 50
  });
  it("says nothing about a handful of nights", () => {
    expect(stillSells({ soldByLead: new Map([[2, 9]]), unsold: 20 })(5)).toBeNull();
  });
  it("never sees a better chance closer to the night", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(365), fc.nat(50)), { maxLength: 30 }),
        fc.nat(400),
        (sold, unsold) => {
          const by = new Map<number, number>();
          for (const [lead, k] of sold) by.set(lead, (by.get(lead) ?? 0) + k);
          const chance = stillSells({ soldByLead: by, unsold });
          let last = 0;
          for (let d = 0; d <= 365; d++) {
            const c = chance(d);
            if (c === null) continue;
            expect(c).toBeGreaterThanOrEqual(last);
            expect(c).toBeLessThanOrEqual(100);
            last = c;
          }
        },
      ),
    );
  });
});

describe("what the past says", () => {
  // 2026-10-01 is a Thursday, and so is the day 364 days earlier
  const isWeekend = (i: number) => [1, 2].includes(((i % 7) + 7) % 7);
  it("compares a weekend night with last year's weekends", () => {
    const sold = new Map(
      Array.from({ length: 40 }, (_, i) => [i - 10, isWeekend(i - 10) ? 20_000 : 12_000] as const),
    );
    const last = sameNightsLastYear(sold, isWeekend);
    expect(last(15)).toBe(20_000);
    expect(last(17)).toBe(12_000);
    expect(last(60)).toBeNull();
  });
  it("needs four sales, and one expensive night does not move it", () => {
    const three = new Map([
      [17, 10_000],
      [18, 10_000],
      [19, 90_000],
    ]);
    expect(sameNightsLastYear(three, isWeekend)(17)).toBeNull();
    expect(sameNightsLastYear(new Map([...three, [20, 11_000]]), isWeekend)(17)).toBe(10_000);
  });
  it("looks at the city before the house, when there are enough places", () => {
    const share = (sold: number, available: number) => ({ sold, available });
    expect(crowdAround(share(5, 6), share(9, 10))).toEqual({ bookedPct: 83, around: "city" });
    expect(crowdAround(share(3, 3), share(9, 10))).toEqual({ bookedPct: 90, around: "property" });
    expect(crowdAround(share(3, 3), share(1, 1))).toBeNull();
  });
  it("asks everybody's late guests when a listing has had too few", () => {
    const some = { nights: 3, bookings: 7 };
    const many = { nights: 2, bookings: 40 };
    expect(lateStayOf(some, many)).toBe(2);
    expect(lateStayOf({ ...some, bookings: 8 }, many)).toBe(3);
    expect(lateStayOf(some, some)).toBeNull();
  });
});

const restrictions: fc.Arbitrary<RestrictionValues> = fc
  .record({
    rate: fc.option(fc.integer({ min: 2_000, max: 40_000 }), { nil: undefined, freq: 8 }),
    minStay: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined }),
    minStayArrival: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined, freq: 2 }),
    minStayThrough: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined, freq: 2 }),
    maxStay: fc.option(fc.integer({ min: 1, max: 10 }), { nil: undefined, freq: 2 }),
    closedToArrival: fc.constantFrom(undefined, undefined, undefined, undefined, false, true),
    closedToDeparture: fc.constantFrom(undefined, undefined, undefined, undefined, false, true),
    stopSell: fc.constantFrom(undefined, undefined, undefined, undefined, false, true),
  })
  .map((v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)));

describe("stayFits", () => {
  it("gives the answer of the check that takes the booking", () => {
    fc.assert(
      fc.property(
        fc.array(restrictions, { minLength: 1, maxLength: 9 }),
        fc.nat(8),
        fc.integer({ min: 1, max: 9 }),
        (cells, from, length) => {
          const ds = dates(cells.length);
          if (from + length > cells.length) return;
          const { ok } = checkSellable({
            arrivalDate: ds[from]!,
            departureDate: TODAY.plusDays(from + length).toString(),
            rateCells: cells.map((values, i) => ({ ratePlanId: "main", date: ds[i]!, values })),
            availability: new Map(ds.map((d) => [d, 1])),
          });
          expect(stayFits(cells, from, length)).toBe(ok);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("nights nobody can book", () => {
  const e = evidence({ rules: { handled: only(), gapsUpTo: 0 } });
  const long = n(12_000, { minStay: 4 });

  it("offers the stay that fits between two others", () => {
    const [o, ...rest] = nightOpportunities(room([long, "x", long, long, "x", "x"]), e);
    // tonight on its own is a gap too
    expect(rest).toHaveLength(1);
    expect(o).toMatchObject({ kind: "gap", nights: ["2026-10-01"], amountMinor: 12_000 });
    expect(rest[0]).toMatchObject({
      kind: "gap",
      nights: ["2026-10-03", "2026-10-04"],
      amountMinor: 24_000,
      facts: { length: 2, minStay: 4 },
      changes: [
        { ratePlanId: "main", date: "2026-10-03", values: { minStay: 2 } },
        { ratePlanId: "main", date: "2026-10-04", values: { minStay: 2 } },
      ],
    });
  });
  it("leaves nights alone when any plan already takes a stay there", () => {
    const r = room(["x", long, long, "x"]);
    const flexible = { ...r.plans[0]!, ratePlanId: "flex", nights: r.dates.map(() => n(9_000)) };
    expect(nightOpportunities({ ...r, plans: [...r.plans, flexible] }, e)).toEqual([]);
  });
  it("offers nothing it cannot fix: check-in closed on the only morning", () => {
    const shut = n(12_000, { minStay: 4, closedToArrival: true });
    expect(nightOpportunities(room(["x", shut, shut, "x"]), e)).toEqual([]);
  });
  it("does not take the end of the calendar for a booking", () => {
    expect(nightOpportunities(room(["x", long, long]), e)).toEqual([]);
  });
  it("leaves it to a gap rule, up to the length of that rule", () => {
    const gap = (nights: number) => room(["x", ...Array<PlanNight>(nights).fill(long), "x"]);
    const withRule = evidence({ rules: { handled: only(), gapsUpTo: 2 } });
    expect(nightOpportunities(gap(2), withRule)).toEqual([]);
    expect(nightOpportunities(gap(3), withRule)).toHaveLength(1);
  });
  it("counts every free room of a type", () => {
    const r = room(["x", long, "x"]);
    expect(nightOpportunities({ ...r, available: [0, 3, 0] }, e)[0]!.amountMinor).toBe(36_000);
  });
});

describe("late guests who stay shorter", () => {
  const e = evidence({ lateStay: 2, rules: { handled: only("late_stay"), gapsUpTo: 0 } });
  it("accepts their usual stay on the coming nights only", () => {
    const nights = Array.from({ length: 30 }, () => n(10_000, { minStay: 5, minStayThrough: 3 }));
    const found = nightOpportunities(room(nights), e);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "late_stay", facts: { usual: 2, minStay: 5 } });
    expect(found[0]!.nights).toEqual(dates(11));
    expect(found[0]!.changes[0]!.values).toEqual({ minStay: 2, minStayThrough: 2 });
  });
  it("offers nothing when only a night further ahead stands in the way", () => {
    // arrivals in the coming ten days cannot leave on the day; the long minimum starts after them
    const coming = Array.from({ length: 11 }, () => n(9_000, { closedToDeparture: true }));
    expect(nightOpportunities(room([...coming, n(9_000, { minStayThrough: 3 }), "x"]), e)).toEqual(
      [],
    );
  });
  it("has nothing to say when such a stay already fits", () => {
    const nights = Array.from({ length: 30 }, (_, i) => n(10_000, { minStay: i === 4 ? 2 : 5 }));
    expect(nightOpportunities(room(nights), e)).toEqual([]);
  });
});

describe("nights closed by hand", () => {
  const e = evidence({ rules: { handled: only(), gapsUpTo: 0 } });
  const shut = n(10_000, { stopSell: true });
  it("offers to open them", () => {
    const found = nightOpportunities(room([n(10_000), shut, shut, n(10_000), n(10_000)]), e);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      kind: "closed",
      nights: ["2026-10-02", "2026-10-03"],
      amountMinor: 20_000,
    });
    expect(found[0]!.changes.map((c) => c.values)).toEqual([
      { stopSell: false },
      { stopSell: false },
    ]);
  });
  it("respects a note, tonight, a long closure and the end of the calendar", () => {
    const noted = night({ rate: 10_000, stopSell: true }, { noted: true });
    const f = n(10_000);
    expect(nightOpportunities(room([f, noted, f]), e)).toEqual([]);
    expect(nightOpportunities(room([shut, f, f]), e)).toEqual([]);
    expect(nightOpportunities(room([f, ...Array<PlanNight>(22).fill(shut), f]), e)).toEqual([]);
    expect(nightOpportunities(room([f, shut, shut]), e)).toEqual([]);
  });
  it("is not closed while another plan sells it", () => {
    const r = room([n(10_000), shut, n(10_000)]);
    const other = { ...r.plans[0]!, ratePlanId: "b", nights: r.dates.map(() => n(9_000)) };
    expect(nightOpportunities({ ...r, plans: [...r.plans, other] }, e)).toEqual([]);
  });
});

describe("this week's free nights", () => {
  const e = evidence({ rules: { handled: only("soon"), gapsUpTo: 0 }, chance: () => 34 });
  it("proposes a lower price and counts what it would bring", () => {
    const nights = [n(10_000), "x" as const, n(11_000), ...Array<PlanNight>(9).fill(n(10_000))];
    const [o] = nightOpportunities(room(nights), e);
    expect(o).toMatchObject({
      kind: "soon",
      chancePct: 34,
      facts: { cutBps: 1_500, averageMinor: 10_166, newMinor: 8_650 },
    });
    expect(o!.nights).toEqual(["2026-10-01", ...dates(7).slice(2)]);
    expect(o!.changes[0]!.values).toEqual({ rate: 8_500 });
    expect(o!.changes[1]!.values).toEqual({ rate: 9_400 }); // 93.50 rounds to a whole euro
    expect(o!.amountMinor).toBe(8_500 * 5 + 9_400);
  });
  it("moves the prices per number of guests along", () => {
    const [o] = nightOpportunities(room([n(10_000, { rates: { 1: 8_000, 2: 10_000 } })]), e);
    expect(o!.changes[0]!.values).toEqual({ rate: 8_500, rates: { 1: 6_800, 2: 8_500 } });
  });
  it("gives nothing away where late nights sell anyway", () => {
    const nights = Array<PlanNight>(9).fill(n(10_000));
    expect(nightOpportunities(room(nights), { ...e, chance: () => 60 })).toEqual([]);
    const cold = nightOpportunities(room(nights), { ...e, chance: (d) => 10 * d + 20 });
    expect(cold[0]!.nights).toEqual(dates(4));
  });
  it("stops at the lowest price and leaves decided prices alone", () => {
    const r = room([n(10_000), night({ rate: 10_000 }, { settled: true }), n(9_000)], {
      floor: 9_000,
    });
    const [o] = nightOpportunities(r, e);
    expect(o!.nights).toEqual(["2026-10-01"]);
    expect(o!.changes.map((c) => c.values)).toEqual([{ rate: 9_000 }]);
  });
});

describe("cheaper than last year", () => {
  const e = evidence({
    rules: { handled: only("low_price"), gapsUpTo: 0 },
    lastYear: () => 15_040,
  });
  it("proposes last year's level in one stretch per season", () => {
    const nights = Array.from({ length: 60 }, (_, i) =>
      (i >= 20 && i < 24) || (i >= 40 && i < 43) ? n(10_000) : n(14_000),
    );
    const found = nightOpportunities(room(nights), e);
    expect(found.map((o) => o.nights.length)).toEqual([4, 3]);
    expect(found[0]).toMatchObject({
      facts: { averageMinor: 10_000, newMinor: 15_000, lastYearMinor: 15_040 },
      amountMinor: 4 * 5_000,
    });
    expect(found[0]!.changes[0]!.values).toEqual({ rate: 15_000 });
  });
  it("stops at the highest price and keeps the distance between plans", () => {
    const r = room(Array<PlanNight>(20).fill(n(10_000)), { ceiling: 13_000 });
    const other = {
      ratePlanId: "nonref",
      floorMinor: null,
      ceilingMinor: null,
      nights: r.dates.map(() => n(9_000)),
    };
    const [o] = nightOpportunities({ ...r, plans: [...r.plans, other] }, e);
    expect(o!.changes.find((c) => c.ratePlanId === "main")!.values).toEqual({ rate: 13_000 });
    // 9 of 10 of last year's 150
    expect(o!.changes.find((c) => c.ratePlanId === "nonref")!.values).toEqual({ rate: 13_500 });
    expect(o!.amountMinor).toBe(6 * 3_000);
  });
  it("ignores near nights and a stray one", () => {
    const nights = Array.from({ length: 40 }, (_, i) => n(i < 14 || i === 30 ? 10_000 : 15_000));
    expect(nightOpportunities(room(nights), e)).toEqual([]);
  });
});

describe("the last free nights around", () => {
  const e = evidence({
    rules: { handled: only("busy"), gapsUpTo: 0 },
    crowd: (i) => ({ bookedPct: i === 9 ? 92 : 40, around: "city" }),
  });
  it("proposes a tenth more when the price has not moved", () => {
    const [o] = nightOpportunities(room(Array<PlanNight>(30).fill(n(10_000))), e);
    expect(o).toMatchObject({
      kind: "busy",
      nights: ["2026-10-10"],
      amountMinor: 1_000,
      facts: { bookedPct: 92, around: "city", averageMinor: 10_000, newMinor: 11_000 },
    });
  });
  it("says nothing when it is dearer than its neighbours already", () => {
    const nights = Array.from({ length: 30 }, (_, i) => n(i === 9 ? 12_000 : 10_000));
    expect(nightOpportunities(room(nights), e)).toEqual([]);
  });
});

/** Stretches of like nights, in every state the finders can meet. */
const calendar = fc
  .record({
    days: fc
      .array(
        fc.record({
          length: fc.integer({ min: 1, max: 9 }),
          left: fc.constantFrom(0, 0, 1, 1, 1, 2),
          values: restrictions,
          settled: fc.integer({ max: 4, min: 0 }).map((k) => k === 0),
          noted: fc.integer({ max: 4, min: 0 }).map((k) => k === 0),
          /** Last year's price as a share of this year's, in percent. */
          last: fc.option(fc.integer({ min: 50, max: 250 }), { nil: null }),
          booked: fc.integer({ min: 0, max: 100 }),
        }),
        { minLength: 1, maxLength: 30 },
      )
      .map((stretches) =>
        stretches.flatMap(({ length, last, ...d }) =>
          Array.from({ length }, () => ({
            ...d,
            last:
              last === null || d.values.rate === undefined
                ? null
                : Math.round((d.values.rate * last) / 100),
          })),
        ),
      ),
    floor: fc.option(fc.integer({ min: 1_000, max: 20_000 }), { nil: undefined }),
    ceiling: fc.option(fc.integer({ min: 20_000, max: 60_000 }), { nil: undefined }),
    usual: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
    roundTo: fc.constantFrom(1, 100, 500),
  })
  .filter((c) => c.days.length > 0);
const build = (c: typeof calendar extends fc.Arbitrary<infer T> ? T : never) => {
  const r = room(
    c.days.map((d) => night(d.values, { settled: d.settled, noted: d.noted })),
    {
      available: c.days.map((d) => d.left),
      roundTo: c.roundTo,
      ...(c.floor === undefined ? {} : { floor: c.floor }),
      ...(c.ceiling === undefined ? {} : { ceiling: c.ceiling }),
    },
  );
  const e = evidence({
    lateStay: c.usual,
    lastYear: (i) => c.days[i]!.last,
    crowd: (i) => ({ bookedPct: c.days[i]!.booked, around: i % 2 === 0 ? "city" : "property" }),
  });
  return { r, e, found: nightOpportunities(r, e) };
};

describe("every opportunity, in every calendar", () => {
  it("has met every kind in the calendars it is tried on", () => {
    const kinds = new Set(
      fc
        .sample(calendar, { numRuns: 300, seed: 7 })
        .flatMap((c) => build(c).found.map((o) => o.kind)),
    );
    expect([...kinds].sort()).toEqual(["busy", "closed", "gap", "late_stay", "low_price", "soon"]);
  });

  it("is about a night once, with a room left and an amount that adds up", () => {
    fc.assert(
      fc.property(calendar, (c) => {
        const { r, found } = build(c);
        const nights = found.flatMap((o) => o.nights);
        expect(new Set(nights).size).toBe(nights.length);
        expect(new Set(found.map((o) => o.key)).size).toBe(found.length);
        for (const o of found) {
          for (const d of o.nights) expect(r.available[r.dates.indexOf(d)]).toBeGreaterThan(0);
          expect(o.nights).toEqual([...o.nights].sort());
          expect(Number.isSafeInteger(o.amountMinor)).toBe(true);
          expect(o.amountMinor).toBeGreaterThan(0);
          expect(o.changes.length).toBeGreaterThan(0);
          for (const ch of o.changes) expect(o.nights).toContain(ch.date);
        }
        const total = found.reduce((s, o) => s + o.amountMinor, 0);
        expect(nightTotals(found)).toEqual(
          total === 0 ? [] : [{ currency: "EUR", amountMinor: total }],
        );
      }),
    );
  });

  it("changes prices one way only, inside the host's limits", () => {
    fc.assert(
      fc.property(calendar, (c) => {
        const { r, found } = build(c);
        for (const o of found)
          for (const ch of o.changes) {
            const before = r.plans[0]!.nights[r.dates.indexOf(ch.date)]!;
            if (ch.values.rate === undefined) continue;
            expect(before.settled).toBe(false);
            expect(Number.isSafeInteger(ch.values.rate)).toBe(true);
            if (o.kind === "soon") {
              expect(ch.values.rate).toBeLessThan(before.values.rate!);
              if (c.floor !== undefined)
                expect(ch.values.rate).toBeGreaterThanOrEqual(
                  Math.min(c.floor, before.values.rate!),
                );
            } else {
              expect(["low_price", "busy"]).toContain(o.kind);
              expect(ch.values.rate).toBeGreaterThan(before.values.rate!);
              if (c.ceiling !== undefined)
                expect(ch.values.rate).toBeLessThanOrEqual(
                  Math.max(c.ceiling, before.values.rate!),
                );
            }
          }
      }),
    );
  });

  it("makes a gap bookable, and only a gap that was not", () => {
    fc.assert(
      fc.property(calendar, (c) => {
        const { r, found } = build(c);
        const cells = (x: RoomNights) =>
          x.plans[0]!.nights.map((k, i) => (x.available[i]! > 0 ? k!.values : null));
        for (const o of found.filter((k) => k.kind === "gap")) {
          const from = r.dates.indexOf(o.nights[0]!);
          const fits = (x: RoomNights) => {
            for (let i = from; i < from + o.nights.length; i++)
              for (let k = 1; i + k <= from + o.nights.length; k++)
                if (stayFits(cells(x), i, k)) return true;
            return false;
          };
          expect(fits(r)).toBe(false);
          expect(fits(apply(r, o.changes))).toBe(true);
        }
      }),
    );
  });

  it("stays quiet about nights somebody has decided on", () => {
    fc.assert(
      fc.property(calendar, (c) => {
        const { r, e, found } = build(c);
        const said = new Set(
          found.flatMap((o) => o.nights.map((d) => `${o.kind}|${String(r.dates.indexOf(d))}`)),
        );
        const again = nightOpportunities(r, {
          ...e,
          decided: (kind, i) => said.has(`${kind}|${String(i)}`),
        });
        for (const o of again)
          for (const d of o.nights)
            expect(said.has(`${o.kind}|${String(r.dates.indexOf(d))}`)).toBe(false);
      }),
    );
  });
});

describe("coveredByRules", () => {
  const rule = (
    condition: RuleCondition,
    action: Partial<PricingRule["action"]> = {},
    over: Partial<PricingRule> = {},
  ): PricingRule => ({
    id: "r",
    version: 1,
    name: "r",
    condition,
    action: { adjustBps: -1000, minStay: null, ...action },
    propertyIds: null,
    enabled: true,
    ...over,
  });
  it("reads what the rules of one listing look after", () => {
    const c = coveredByRules(
      [
        rule({ kind: "gap", maxNights: 3 }),
        rule({ kind: "weekday", days: ["fr"] }, { adjustBps: 1200 }, { propertyIds: ["p1"] }),
        rule(
          { kind: "lead_time", minDays: null, maxDays: 5 },
          { minStay: { op: "downTo", nights: 1 } },
        ),
        rule(
          { kind: "occupancy", measure: "around", minPct: 75, maxPct: null, withinDays: 60 },
          { adjustBps: 1000 },
          { enabled: false },
        ),
      ],
      "p1",
    );
    expect(c.gapsUpTo).toBe(3);
    expect([...c.handled].sort()).toEqual(["late_stay", "soon", "weekend"]);
  });
  it("is not looked after by another listing's rules or by a rule for far away nights", () => {
    const c = coveredByRules(
      [
        rule({ kind: "weekday", days: ["fr"] }, {}, { propertyIds: ["p2"] }),
        rule({ kind: "lead_time", minDays: 120, maxDays: null }, { adjustBps: 800 }),
      ],
      "p1",
    );
    expect(c.handled.size).toBe(0);
  });
});

describe("weekendOpportunity", () => {
  // 2026-10-01 is a Thursday
  const isWeekend = (i: number) => i % 7 === 1 || i % 7 === 2;
  const flat = room(Array<PlanNight>(28).fill(n(10_000)));
  const sold = (weekend: number, weekday: number) => ({
    weekend: { sold: weekend, available: 100 },
    weekday: { sold: weekday, available: 100 },
  });
  it("sees weekends that fill first at a weekday's price", () => {
    expect(weekendOpportunity([flat], sold(88, 60), isWeekend)).toMatchObject({
      kind: "weekend",
      amountMinor: 8 * 1_200,
      chancePct: 88,
      facts: { weekendPct: 88, weekdayPct: 60, raiseBps: 1_200 },
    });
  });
  it("adds up the room types of a house", () => {
    const o = weekendOpportunity([flat, { ...flat, roomTypeId: "rt2" }], sold(88, 60), isWeekend);
    expect(o).toMatchObject({ roomTypeId: null, amountMinor: 16 * 1_200 });
    expect(o!.nights).toHaveLength(8);
  });
  it("needs a clear lead, enough nights and a price that has not moved", () => {
    expect(weekendOpportunity([flat], sold(70, 60), isWeekend)).toBeNull();
    expect(
      weekendOpportunity(
        [flat],
        { weekend: { sold: 9, available: 10 }, weekday: { sold: 2, available: 100 } },
        isWeekend,
      ),
    ).toBeNull();
    const dear = room(Array.from({ length: 28 }, (_, i) => n(isWeekend(i) ? 10_600 : 10_000)));
    expect(weekendOpportunity([dear], sold(88, 60), isWeekend)).toBeNull();
  });
});

describe("extendOpportunities", () => {
  const stay = (bookingId: string, departure: string) => ({
    bookingId,
    threadId: null,
    roomTypeId: "rt1",
    arrival: "2026-09-28",
    departure,
  });
  const f = n(10_000);
  it("finds the free nights right after a stay", () => {
    const found = extendOpportunities(
      room(["x", "x", f, f, "x", "x"]),
      [stay("b1", "2026-10-03"), stay("b2", "2026-10-06")],
      () => false,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      key: "extend:b1",
      nights: ["2026-10-03", "2026-10-04"],
      amountMinor: 20_000,
    });
  });
  it("asks one guest per free night, and nobody twice", () => {
    const r = room(["x", f, "x"]);
    const two = [stay("b1", "2026-10-02"), stay("b2", "2026-10-02")];
    expect(extendOpportunities(r, two, () => false)).toHaveLength(1);
    expect(extendOpportunities(r, two, (id) => id === "b1")[0]!.key).toBe("extend:b2");
  });
  it("lets long free stretches sell by themselves unless they start in days", () => {
    const open = (from: number) =>
      room(Array.from({ length: 20 }, (_, i) => (i < from ? ("x" as const) : f)));
    const far = extendOpportunities(open(6), [stay("b1", "2026-10-07")], () => false);
    const near = extendOpportunities(open(2), [stay("b1", "2026-10-03")], () => false);
    expect(far).toEqual([]);
    expect(near[0]!.nights).toHaveLength(3);
  });
});

describe("channelOpportunities", () => {
  const listing = (id: string, over: Partial<ChannelListing> = {}): ChannelListing => ({
    propertyId: id,
    currency: "EUR",
    connections: [{ id: `${id}-bcom`, channel: "BookingCom", works: true }],
    revenue: [{ channel: "booking_com", minor: 600_000 }],
    ...over,
  });
  it("finds the channel most of the others earn on", () => {
    const found = channelOpportunities(
      [
        listing("a"),
        listing("b", { revenue: [{ channel: "booking_com", minor: 900_000 }] }),
        listing("c", { connections: [], revenue: [] }),
      ],
      6,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      kind: "channel_missing",
      propertyId: "c",
      amountMinor: 100_000, // the lower middle of 1,000 and 1,500 a month
      facts: { channel: "booking_com" },
    });
  });
  it("finds a channel that earned and stopped", () => {
    const [o] = channelOpportunities(
      [listing("a", { connections: [{ id: "x1", channel: "BookingCom", works: false }] })],
      6,
    );
    expect(o).toMatchObject({
      kind: "channel_off",
      amountMinor: 100_000,
      facts: { channel: "booking_com", connectionId: "x1" },
    });
  });
  it("does not suggest what only one listing does, or what earns nothing", () => {
    const none = listing("c", { connections: [], revenue: [] });
    expect(channelOpportunities([listing("a"), none], 6)).toEqual([]);
    expect(
      channelOpportunities([listing("a", { revenue: [] }), listing("b", { revenue: [] }), none], 6),
    ).toEqual([]);
  });
  it("leaves the booking site out: it has its own page", () => {
    const direct = { connections: [{ id: "d", channel: "direct", works: true }] };
    expect(
      channelOpportunities(
        [
          listing("a", { ...direct, revenue: [{ channel: "direct", minor: 100 }] }),
          listing("b", { ...direct, revenue: [{ channel: "direct", minor: 100 }] }),
          listing("c", { connections: [], revenue: [] }),
        ],
        6,
      ),
    ).toEqual([]);
  });
});

describe("groupOpportunities", () => {
  const o = (over: Partial<Opportunity>): Opportunity => ({
    kind: "soon",
    key: "k",
    propertyId: "p1",
    roomTypeId: "rt1",
    currency: "EUR",
    nights: [],
    amountMinor: 1_000,
    chancePct: null,
    facts: { kind: "closed" },
    changes: [],
    ...over,
  });
  it("hides nights for good and set-ups for a while", () => {
    expect(hiddenUntil("gap", "2026-12-27")).toBeNull();
    expect(hiddenUntil("rules", "2026-12-27")).toBe("2027-01-03");
    expect(hiddenUntil("weekend", "2026-12-27")).toBe("2027-03-27");
  });
  it("shows what waits for a yes before nights, and set-ups last", () => {
    const groups = groupOpportunities([
      o({ kind: "weekend", key: "1", amountMinor: 900_000 }),
      o({ kind: "gap", key: "2" }),
      o({ kind: "rules", key: "3", amountMinor: 0 }),
      o({ kind: "channel_off", key: "4" }),
    ]);
    expect(groups.map((g) => g.kind)).toEqual(["channel_off", "rules", "gap", "weekend"]);
  });
  it("puts likely money first and never adds two currencies", () => {
    const groups = groupOpportunities([
      o({ kind: "low_price", key: "1", amountMinor: 50_000, chancePct: 10 }),
      o({ kind: "soon", key: "2", amountMinor: 20_000, chancePct: 60 }),
      o({ kind: "soon", key: "3", amountMinor: 30_000, chancePct: 60, currency: "GBP" }),
      o({ kind: "unpaid", key: "4", amountMinor: 40_000 }),
    ]);
    expect(groups.map((g) => g.kind)).toEqual(["unpaid", "soon", "low_price"]);
    expect(groups[1]!.items.map((x) => x.key)).toEqual(["3", "2"]);
    expect(groups[1]!.totals).toEqual([
      { currency: "GBP", amountMinor: 30_000 },
      { currency: "EUR", amountMinor: 20_000 },
    ]);
  });
  it("adds up nights only: a channel's monthly money is another kind of number", () => {
    expect(
      nightTotals([o({ kind: "gap" }), o({ kind: "channel_missing" }), o({ kind: "weekend" })]),
    ).toEqual([{ currency: "EUR", amountMinor: 1_000 }]);
  });
});

describe("opportunityVersion", () => {
  const gap = (rate: number, minStay: number, amountMinor = 20_000): Opportunity => ({
    kind: "gap",
    key: "gap:rt1:2027-01-01",
    propertyId: "p1",
    roomTypeId: "rt1",
    currency: "EUR",
    nights: ["2027-01-01", "2027-01-02"],
    amountMinor,
    chancePct: 40,
    facts: { kind: "gap", length: 2, minStay: 3 },
    changes: [
      { ratePlanId: "a", date: "2027-01-01", values: { rate, minStay } },
      { ratePlanId: "a", date: "2027-01-02", values: { rate, minStay } },
    ],
  });
  it("is the same for the same nights, amount and values, whatever moved around them", () => {
    expect(opportunityVersion(gap(9_000, 2))).toBe(opportunityVersion(gap(9_000, 2)));
    expect(opportunityVersion({ ...gap(9_000, 2), chancePct: 12 })).toBe(
      opportunityVersion(gap(9_000, 2)),
    );
  });
  it("changes with anything the button would do or say differently", () => {
    const seen = opportunityVersion(gap(9_000, 2));
    const others = [
      gap(9_100, 2),
      gap(9_000, 1),
      gap(9_000, 2, 21_000),
      { ...gap(9_000, 2), nights: ["2027-01-01"] },
      { ...gap(9_000, 2), changes: gap(9_000, 2).changes.slice(0, 1) },
    ];
    for (const o of others) expect(opportunityVersion(o)).not.toBe(seen);
  });
});

describe("stayOnMessage", () => {
  const stay = { firstName: "Ana", nights: 2, until: "2027-01-02" };
  it("writes in the guest's language, whatever the region", () => {
    expect(stayOnMessage({ ...stay, language: "pt-BR" })).toBe(
      "Olá Ana,\n\nO alojamento está livre logo a seguir à sua estadia, até sábado, 2 de janeiro. Gostaria de ficar até mais 2 noites? Diga-me quanto tempo e envio-lhe a alteração para confirmar.",
    );
    expect(stayOnMessage({ ...stay, language: "fr" })).toContain("jusqu’au samedi 2 janvier");
  });
  it("falls back to English, and to a greeting without a name", () => {
    const text = stayOnMessage({ language: "ja", firstName: " ", nights: 1, until: "2027-01-02" });
    expect(text).toBe(
      "Hello,\n\nThe place is free right after your stay, until Saturday 2 January. Would you like to stay one night longer? Tell me how long and I will send you the change to confirm.",
    );
  });
});
