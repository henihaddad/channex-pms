import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { RateCell, RestrictionValues } from "../inventory/ari.js";
import { unsellableGaps } from "../inventory/gaps.js";
import { GUEST_LANGUAGES } from "../mail/types.js";
import { checkSellable } from "../operations/staff-booking.js";
import { DEFAULT_SMART_PRICING } from "../pricing/smart/settings.js";
import { opensGapsUpTo } from "../pricing/smart/plan.js";
import { byText } from "../shared/order.js";
import { LocalDate } from "../shared/local-date.js";
import {
  channelOpportunities,
  extendOpportunities,
  groupOpportunities,
  hiddenUntil,
  isNightKind,
  lateStayOf,
  nightOpportunities,
  opportunityVersion,
  stayFits,
  stayOnMessage,
  stillSells,
  withinReach,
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
  version: 7,
  byHand: false,
  explained: false,
  ...over,
});
const n = (rate: number, over: RestrictionValues = {}) => night({ rate, ...over });
/** `x` is sold; every other night is as it stands, with one room free. */
const room = (
  nights: ReadonlyArray<PlanNight | "x">,
  over: Partial<RoomNights> = {},
): RoomNights => {
  const free = nights.map((k) => (k === "x" ? 0 : 1));
  return {
    propertyId: "p1",
    roomTypeId: "rt1",
    currency: "EUR",
    dates: dates(nights.length),
    free,
    left: free,
    opensLater: nights.length,
    prepares: 0,
    plans: [
      { ratePlanId: "main", gapsUpTo: 0, nights: nights.map((k) => (k === "x" ? n(10_000) : k)) },
    ],
    ...over,
  };
};
const evidence = (over: Partial<NightEvidence> = {}): NightEvidence => ({
  chance: () => null,
  lateStay: null,
  decided: () => false,
  ...over,
});
/** The calendar after somebody pressed the button. */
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

describe("lateStayOf", () => {
  it("asks everybody's late guests when a listing has had too few", () => {
    const some = { nights: 3, bookings: 7 };
    const many = { nights: 2, bookings: 40 };
    expect(lateStayOf(some, many)).toBe(2);
    expect(lateStayOf({ ...some, bookings: 8 }, many)).toBe(3);
    expect(lateStayOf(some, some)).toBeNull();
    expect(lateStayOf(undefined, undefined)).toBeNull();
  });
});

const sometimes = <T>(...said: T[]) =>
  fc.constantFrom<T | undefined>(undefined, undefined, undefined, undefined, ...said);
const restrictions: fc.Arbitrary<RestrictionValues> = fc
  .record({
    rate: fc.option(fc.integer({ min: 2_000, max: 40_000 }), { nil: undefined, freq: 8 }),
    minStay: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined }),
    minStayArrival: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined, freq: 2 }),
    minStayThrough: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined, freq: 2 }),
    maxStay: fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined, freq: 2 }),
    closedToArrival: sometimes(false, true),
    closedToDeparture: sometimes(false, true),
    stopSell: sometimes(false, true),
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
          expect(stayFits((i) => cells[i] ?? null, from, length)).toBe(ok);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("nights nobody can book", () => {
  const long = n(12_000, { minStay: 4 });

  it("offers the stay that fits between two others", () => {
    const found = nightOpportunities(room([long, "x", long, long, "x", "x"]), evidence());
    // tonight on its own is a gap too
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ kind: "gap", nights: ["2026-10-01"], amountMinor: 12_000 });
    expect(found[1]).toMatchObject({
      kind: "gap",
      nights: ["2026-10-03", "2026-10-04"],
      amountMinor: 24_000,
      facts: { length: 2, minStay: 4 },
      changes: [
        { ratePlanId: "main", date: "2026-10-03", values: { minStay: 2 }, expectedVersion: 7 },
        { ratePlanId: "main", date: "2026-10-04", values: { minStay: 2 }, expectedVersion: 7 },
      ],
    });
  });

  it("leaves nights alone when any plan already takes a stay there", () => {
    const r = room(["x", long, long, "x"]);
    const flexible = { ratePlanId: "flex", gapsUpTo: 0, nights: r.dates.map(() => n(9_000)) };
    expect(nightOpportunities({ ...r, plans: [...r.plans, flexible] }, evidence())).toEqual([]);
  });

  it("offers nothing it cannot fix: check-in closed on the only morning", () => {
    const shut = n(12_000, { minStay: 4, closedToArrival: true });
    expect(nightOpportunities(room(["x", shut, shut, "x"]), evidence())).toEqual([]);
  });

  it("does not take the end of the calendar for a booking", () => {
    expect(nightOpportunities(room(["x", long, long]), evidence())).toEqual([]);
  });

  it("knows that a night which only opens later belongs to a longer stretch", () => {
    // two nights are open, the next three open next month: a stay of four will fit then
    const r = room(["x", long, long, long, long, long, "x"], { opensLater: 3 });
    expect(nightOpportunities(r, evidence())).toEqual([]);
  });

  it("does not offer what the booking rules keep: the day that prepares the place", () => {
    const r = room(["x", long, long, long, "x"], { left: [0, 0, 1, 0, 0], prepares: 1 });
    expect(nightOpportunities(r, evidence())[0]).toMatchObject({
      nights: ["2026-10-03"],
      facts: { length: 1 },
    });
  });

  it("counts every free room of a type", () => {
    const r = room(["x", long, "x"], { left: [0, 3, 0] });
    expect(nightOpportunities(r, evidence())[0]!.amountMinor).toBe(36_000);
  });

  describe("where smart pricing is on", () => {
    const gap = (nights: PlanNight[], gapsUpTo: number) => {
      const r = room(["x", ...nights, "x"]);
      return { ...r, plans: [{ ...r.plans[0]!, gapsUpTo }] };
    };
    const upTo = opensGapsUpTo({ ...DEFAULT_SMART_PRICING, mode: "autopilot" }, 1);

    it("leaves a short gap to it, and says when it does not look at gaps", () => {
      expect(upTo).toBe(3);
      expect(nightOpportunities(gap([long, long], upTo), evidence())).toEqual([]);
      expect(
        nightOpportunities(
          gap(
            [1, 2, 3, 4].map(() => n(1, { minStay: 5 })),
            upTo,
          ),
          evidence(),
        ),
      ).toEqual([expect.objectContaining({ kind: "gap" })]);
      expect(opensGapsUpTo(DEFAULT_SMART_PRICING, 1)).toBe(0);
      expect(opensGapsUpTo({ ...DEFAULT_SMART_PRICING, mode: "suggest" }, 2)).toBe(0);
      const { factors } = DEFAULT_SMART_PRICING;
      expect(opensGapsUpTo({ mode: "suggest", factors: { ...factors, gaps: false } }, 1)).toBe(0);
    });

    it("offers a gap with a price set by hand, which smart pricing does not touch", () => {
      const priced = night(long.values, { byHand: true });
      expect(nightOpportunities(gap([long, priced], upTo), evidence())).toHaveLength(1);
    });
  });
});

describe("late guests who stay shorter", () => {
  const e = evidence({ lateStay: 2 });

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
  const f = n(10_000);
  const shut = n(10_000, { stopSell: true });

  it("offers to open them", () => {
    const found = nightOpportunities(room([f, shut, shut, f, f]), evidence());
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

  it("respects a reason, one that has begun, a long one and the end of the calendar", () => {
    const explained = night(shut.values, { explained: true });
    const none = (nights: PlanNight[], over: Partial<RoomNights> = {}) =>
      expect(nightOpportunities(room(nights, over), evidence())).toEqual([]);
    none([f, explained, f]);
    none([shut, f, f]);
    none([f, ...Array<PlanNight>(22).fill(shut), f]);
    none([f, shut, shut]);
    // nobody could book it yet, open or closed
    none([f, f, shut, f], { opensLater: 2 });
  });

  it("is not closed while another plan sells it", () => {
    const r = room([f, shut, f]);
    const other = { ratePlanId: "b", gapsUpTo: 0, nights: r.dates.map(() => n(9_000)) };
    expect(nightOpportunities({ ...r, plans: [...r.plans, other] }, evidence())).toEqual([]);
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
          byHand: fc.boolean(),
          explained: fc.integer({ max: 4, min: 0 }).map((k) => k === 0),
        }),
        { minLength: 1, maxLength: 30 },
      )
      .map((stretches) => stretches.flatMap(({ length, ...d }) => Array.from({ length }, () => d))),
    usual: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
    gapsUpTo: fc.constantFrom(0, 0, 3),
    opensLater: fc.integer({ min: 20, max: 300 }),
  })
  .map(({ days, usual, gapsUpTo, opensLater }) => {
    const r = room(
      days.map((d) => night(d.values, { byHand: d.byHand, explained: d.explained })),
      { left: days.map((d) => d.left), opensLater },
    );
    const e = evidence({ lateStay: usual });
    const of: RoomNights = { ...r, plans: r.plans.map((p) => ({ ...p, gapsUpTo })) };
    return { r: of, e, found: nightOpportunities(of, e) };
  });

describe("every opportunity, in every calendar", () => {
  it("has met every kind in the calendars it is tried on", () => {
    const kinds = new Set(
      fc.sample(calendar, { numRuns: 300, seed: 7 }).flatMap((c) => c.found.map((o) => o.kind)),
    );
    expect([...kinds].sort(byText)).toEqual(["closed", "gap", "late_stay"]);
  });

  it("is about a night once, with a room left and an amount that adds up", () => {
    fc.assert(
      fc.property(calendar, ({ r, found }) => {
        const nights = found.flatMap((o) => o.nights);
        expect(new Set(nights).size).toBe(nights.length);
        expect(new Set(found.map((o) => o.key)).size).toBe(found.length);
        for (const o of found) {
          for (const d of o.nights) expect(r.left[r.dates.indexOf(d)]).toBeGreaterThan(0);
          expect(o.nights).toEqual([...o.nights].sort(byText));
          expect(Number.isSafeInteger(o.amountMinor)).toBe(true);
          expect(o.amountMinor).toBeGreaterThan(0);
          expect(o.changes.length).toBeGreaterThan(0);
          for (const ch of o.changes) expect(o.nights).toContain(ch.date);
        }
        const total = found.reduce((s, o) => s + o.amountMinor, 0);
        expect(withinReach(found)).toEqual({
          nights: nights.length,
          totals: total === 0 ? [] : [{ currency: "EUR", amountMinor: total }],
        });
      }),
    );
  });

  it("changes stay rules one way only, and never a price", () => {
    fc.assert(
      fc.property(calendar, ({ r, found }) => {
        for (const o of found)
          for (const { date, values } of o.changes) {
            const before = r.plans[0]!.nights[r.dates.indexOf(date)]!.values;
            expect(values.rate).toBeUndefined();
            expect(values.rates).toBeUndefined();
            if (o.kind === "closed") expect(values).toEqual({ stopSell: false });
            else
              for (const k of ["minStay", "minStayArrival", "minStayThrough"] as const)
                if (values[k] !== undefined) expect(values[k]).toBeLessThan(before[k]!);
          }
      }),
    );
  });

  it("makes a gap bookable, and only a gap that was not", () => {
    fc.assert(
      fc.property(calendar, ({ r, found }) => {
        for (const o of found.filter((k) => k.kind === "gap")) {
          const from = r.dates.indexOf(o.nights[0]!);
          const fits = (x: RoomNights) => {
            const asked = (i: number) =>
              x.left[i]! > 0 ? (x.plans[0]!.nights[i]?.values ?? null) : null;
            for (let i = from; i < from + o.nights.length; i++)
              for (let k = 1; i + k <= from + o.nights.length; k++)
                if (stayFits(asked, i, k)) return true;
            return false;
          };
          expect(fits(r)).toBe(false);
          expect(fits(apply(r, o.changes))).toBe(true);
        }
      }),
    );
  });

  it("has nothing left to say about the nights it has done", () => {
    fc.assert(
      fc.property(calendar, ({ r, e, found }) => {
        const done = apply(
          r,
          found.flatMap((o) => o.changes),
        );
        const said = new Set(found.flatMap((o) => o.nights.map((d) => `${o.kind}|${d}`)));
        for (const o of nightOpportunities(done, e))
          for (const d of o.nights) expect(said.has(`${o.kind}|${d}`)).toBe(false);
      }),
    );
  });

  it("stays quiet about nights somebody has decided on", () => {
    fc.assert(
      fc.property(calendar, ({ r, e, found }) => {
        const said = new Set(found.flatMap((o) => o.nights.map((d) => `${o.kind}|${d}`)));
        const again = nightOpportunities(r, {
          ...e,
          decided: (kind, i) => said.has(`${kind}|${r.dates[i]!}`),
        });
        for (const o of again)
          for (const d of o.nights) expect(said.has(`${o.kind}|${d}`)).toBe(false);
      }),
    );
  });

  it("means the same gaps as the calendar draws (CAL-13)", () => {
    const days = fc.array(
      fc.record({
        free: fc.boolean(),
        minStay: fc.integer({ min: 1, max: 6 }),
        closedToArrival: fc.constantFrom(false, false, false, true),
      }),
      { minLength: 3, maxLength: 60 },
    );
    fc.assert(
      fc.property(days, (all) => {
        const r = room(
          all.map((d) =>
            d.free
              ? n(9_000, { minStay: d.minStay, closedToArrival: d.closedToArrival })
              : ("x" as const),
          ),
        );
        const here = nightOpportunities(r, evidence()).map((o) => [o.nights[0], o.nights.at(-1)]);
        const drawn = unsellableGaps(all.map((d, i) => ({ date: r.dates[i]!, ...d })));
        // the calendar does not know what was before today; here a gap has a way to be opened, too
        const inBoth = drawn.filter((g) => !all[r.dates.indexOf(g.from)]!.closedToArrival);
        expect(here.filter(([from]) => from !== r.dates[0])).toEqual(
          inBoth.filter((g) => g.nights <= 14).map((g) => [g.from, g.to]),
        );
      }),
    );
  });
});

describe("extendOpportunities", () => {
  const stay = (bookingId: string, departure: string) => ({
    bookingId,
    roomTypeId: "rt1",
    arrival: "2026-09-28",
    departure,
  });
  const f = n(10_000);
  const nobody = () => false;

  it("finds the free nights right after a stay", () => {
    const found = extendOpportunities(
      room(["x", "x", f, f, "x", "x"]),
      [stay("b1", "2026-10-03"), stay("b2", "2026-10-06")],
      nobody,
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
    expect(extendOpportunities(r, two, nobody)).toHaveLength(1);
    expect(extendOpportunities(r, two, (id) => id === "b1")[0]!.key).toBe("extend:b2");
  });

  it("lets long free stretches sell by themselves unless they start in days", () => {
    const open = (from: number) =>
      room(Array.from({ length: 20 }, (_, i) => (i < from ? ("x" as const) : f)));
    expect(extendOpportunities(open(6), [stay("b1", "2026-10-07")], nobody)).toEqual([]);
    const near = extendOpportunities(open(2), [stay("b1", "2026-10-03")], nobody);
    expect(near[0]!.nights).toHaveLength(3);
  });

  it("keeps the day that prepares the place, after the longer stay", () => {
    // guests get no night on the day after a stay, nor on the one before the next
    const between = (free: number) =>
      room(["x", ...Array<PlanNight>(free).fill(f), "x"], {
        prepares: 1,
        left: [0, ...Array<number>(free).fill(0), 0],
      });
    const leaves = [stay("b1", "2026-10-02")];
    expect(extendOpportunities(between(3), leaves, nobody)[0]!.nights).toEqual([
      "2026-10-02",
      "2026-10-03",
    ]);
    expect(extendOpportunities(between(1), leaves, nobody)).toEqual([]);
  });

  it("offers no night that is closed or has no price", () => {
    const shut = n(10_000, { stopSell: true });
    const leaves = [stay("b1", "2026-10-02")];
    expect(extendOpportunities(room(["x", shut, f, "x"]), leaves, nobody)).toEqual([]);
    expect(extendOpportunities(room(["x", night({}), "x"]), leaves, nobody)).toEqual([]);
    expect(extendOpportunities(room(["x", f, shut, "x"]), leaves, nobody)[0]!.nights).toEqual([
      "2026-10-02",
    ]);
  });
});

describe("channelOpportunities", () => {
  const listing = (id: string, over: Partial<ChannelListing> = {}): ChannelListing => ({
    propertyId: id,
    currency: "EUR",
    connections: [{ channel: "BookingCom", works: true }],
    revenue: [{ channel: "booking_com", minor: 600_000 }],
    ...over,
  });
  const none = listing("c", { connections: [], revenue: [] });

  it("finds the channel most of the others earn on", () => {
    const more = listing("b", { revenue: [{ channel: "booking_com", minor: 900_000 }] });
    expect(channelOpportunities([listing("a"), more, none], 6)).toEqual([
      expect.objectContaining({
        kind: "channel_missing",
        propertyId: "c",
        amountMinor: 125_000, // the middle of 1,000 and 1,500 a month
        facts: { kind: "channel_missing", channel: "booking_com", earners: 2 },
      }),
    ]);
  });

  it("does not suggest what one listing does, what earns nothing or what is there already", () => {
    expect(channelOpportunities([listing("a"), none], 6)).toEqual([]);
    const idle = { revenue: [] };
    expect(channelOpportunities([listing("a", idle), listing("b", idle), none], 6)).toEqual([]);
    const off = listing("c", { connections: [{ channel: "BookingCom", works: false }] });
    expect(channelOpportunities([listing("a"), listing("b"), off], 6)).toEqual([]);
  });

  it("compares with listings in the same currency", () => {
    const there = { ...none, currency: "GBP" };
    expect(channelOpportunities([listing("a"), listing("b"), there], 6)).toEqual([]);
  });

  it("leaves the booking site out: it has its own page", () => {
    const direct = {
      connections: [{ channel: "direct", works: true }],
      revenue: [{ channel: "direct", minor: 100_000 }],
    };
    expect(channelOpportunities([listing("a", direct), listing("b", direct), none], 6)).toEqual([]);
  });
});

describe("groupOpportunities", () => {
  const o = (over: Partial<Opportunity>): Opportunity => ({
    kind: "gap",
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

  it("hides nights for good and a channel for a while", () => {
    expect(hiddenUntil("gap", "2026-12-27")).toBeNull();
    expect(hiddenUntil("channel_missing", "2026-12-27")).toBe("2027-03-27");
  });

  it("puts likely money first, set-ups last, and never adds two currencies", () => {
    const groups = groupOpportunities([
      o({ kind: "channel_missing", key: "1", amountMinor: 900_000 }),
      o({ kind: "closed", key: "2", amountMinor: 50_000, chancePct: 10 }),
      o({ key: "3", amountMinor: 20_000, chancePct: 60 }),
      o({ key: "4", amountMinor: 30_000, chancePct: 60, currency: "GBP" }),
    ]);
    expect(groups.map((g) => g.kind)).toEqual(["gap", "closed", "channel_missing"]);
    expect(groups[0]!.items.map((x) => x.key)).toEqual(["4", "3"]);
    expect(groups[0]!.totals).toEqual([
      { currency: "GBP", amountMinor: 30_000 },
      { currency: "EUR", amountMinor: 20_000 },
    ]);
  });

  it("counts a night once that is sold as a whole and in parts", () => {
    const parts = [
      { wholeId: "villa", partId: "up", units: 1 },
      { wholeId: "villa", partId: "garden", units: 1 },
    ];
    const at = (roomTypeId: string, nights: string[], amountMinor: number) =>
      o({ key: roomTypeId, roomTypeId, nights, amountMinor });
    const villa = at("villa", ["2026-10-03", "2026-10-04"], 50_000);
    const up = at("up", ["2026-10-04"], 12_000);
    const garden = at("garden", ["2026-10-09"], 9_000);
    const both = (...all: Opportunity[]) => withinReach(all, parts);
    const eur = (amountMinor: number) => [{ currency: "EUR", amountMinor }];
    expect(both(villa, up, garden)).toEqual({ nights: 2, totals: eur(21_000) });
    expect(both(villa, garden)).toEqual({ nights: 3, totals: eur(59_000) });
    const others = [o({ kind: "extend" }), o({ kind: "channel_missing" })];
    expect(withinReach(others)).toEqual({ nights: 0, totals: [] });
    expect(isNightKind("extend")).toBe(false);
  });

  it("has another version when what the button writes or brings has changed", () => {
    const change = {
      ratePlanId: "main",
      date: "2026-10-03",
      values: { minStay: 2 },
      expectedVersion: 7,
    };
    const seen = o({ nights: ["2026-10-03"], changes: [change] });
    const versions = [
      seen,
      { ...seen, amountMinor: 1_100 },
      { ...seen, changes: [{ ...change, values: { minStay: 1 } }] },
      { ...seen, changes: [...seen.changes, { ...change, ratePlanId: "other" }] },
      { ...seen, nights: [...seen.nights, "2026-10-04"] },
    ].map(opportunityVersion);
    expect(new Set(versions).size).toBe(versions.length);
    expect(opportunityVersion({ ...seen })).toBe(versions[0]);
  });
});

describe("the message to a guest who could stay longer", () => {
  const ask = (language: string | null, nights: number, firstName = "Ana") =>
    stayOnMessage({ language, firstName, nights, until: "2026-10-05" });

  it("reads like a person wrote it", () => {
    expect(ask("en-GB", 2)).toBe(
      "Hi Ana,\n\nThe place is free right after your stay, until Monday 5 October. Would you like to stay up to 2 nights longer? Tell me how long and I will send you the change to confirm.",
    );
    expect(ask("fr", 1)).toBe(
      "Bonjour Ana,\n\nLe logement est libre juste après votre séjour, jusqu’au lundi 5 octobre. Souhaitez-vous rester une nuit de plus\u00a0? Dites-moi combien de temps et je vous envoie la modification à confirmer.",
    );
    expect(ask("ja", 1, " ")).toMatch(/^Hello,\n\nThe place/);
    expect(ask("ar", 2)).toContain("ليلتين");
  });

  it("is whole in every language, for one night and for more", () => {
    for (const language of GUEST_LANGUAGES)
      for (const nights of [1, 2, 3]) {
        const text = ask(language, nights);
        expect(text).toContain("Ana");
        expect(text).not.toMatch(/undefined|NaN|\{|\}/);
        expect(text.split("\n\n")).toHaveLength(2);
      }
  });
});
