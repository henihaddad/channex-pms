import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { RestrictionValues } from "../inventory/ari.js";
import { dayNumber, LocalDate } from "../shared/local-date.js";
import {
  DEFAULT_SMART_PRICING,
  demandBps,
  demandReader,
  expectedBps,
  findGaps,
  goalOf,
  GOAL_LEVERS,
  lastMinuteBps,
  learnSettings,
  lookBack,
  paceHistory,
  parseSmartPricing,
  planSmartPrices,
  priceNights,
  roundPrice,
  settingsProblems,
  validateEvent,
  yearShape,
  type NightState,
  type PaceHistory,
  type SmartPricingSettings,
} from "./index.js";

const TODAY = "2026-06-01"; // a Monday
const settings = (over: Partial<SmartPricingSettings> = {}): SmartPricingSettings => ({
  ...DEFAULT_SMART_PRICING,
  mode: "suggest",
  baseMinor: 10_000,
  minMinor: 6_000,
  maxMinor: 30_000,
  weekdayBps: Array.from({ length: 7 }, () => 10_000),
  lastMinute: { offBps: 0, days: 14 },
  farOut: { addBps: 0, afterDays: 180 },
  gap: { offBps: 0, maxNights: 2, fitMinStay: false },
  demand: { upBps: 0, downBps: 0 },
  rounding: "none",
  ...over,
});
const day = (n: number): string => LocalDate.parse(TODAY).plusDays(n).toString();
const night = (n: number, over: Partial<NightState> = {}): NightState => ({
  date: day(n),
  sellable: 1,
  booked: 0,
  ...over,
});
const ctx = { today: TODAY, currency: "EUR", pace: null };
const only = (s: SmartPricingSettings, n: NightState, all: NightState[] = [n]) =>
  priceNights(s, all, ctx).find((p) => p.date === n.date)!;

describe("counting nights", () => {
  it("agrees with the calendar on distances and weekdays, leap days included", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 40_000 }), fc.integer({ min: 0, max: 900 }), (a, n) => {
        const from = LocalDate.parse("1970-01-01").plusDays(a);
        const to = from.plusDays(n);
        expect(dayNumber(to.toString()) - dayNumber(from.toString())).toBe(n);
        expect(((dayNumber(to.toString()) + 3) % 7) + 1).toBe(to.dayOfWeek);
      }),
    );
  });
});

describe("a price is a sum that adds up", () => {
  it("shows each step: base, month, weekday", () => {
    const s = settings({
      monthBps: yearShape("beach"),
      weekdayBps: [10_000, 10_000, 10_000, 10_000, 11_000, 11_500, 10_000],
    });
    // Saturday 25 July 2026: 100 × 1.45 × 1.15
    const p = only(s, night(54));
    expect(p.date).toBe("2026-07-25");
    expect(p.factors.map((f) => [f.key, f.bps, f.amountMinor])).toEqual([
      ["base", 0, 10_000],
      ["month", 4_500, 4_500],
      ["weekday", 1_500, 2_175],
    ]);
    expect(p.priceMinor).toBe(16_675);
  });

  it("always sums to the price, stays inside the limits and takes at most one discount", () => {
    const shapes = fc.array(
      fc.integer({ min: 20, max: 400 }).map((x) => x * 100),
      {
        minLength: 12,
        maxLength: 12,
      },
    );
    const arb = fc.record({
      base: fc.integer({ min: 100, max: 5_000_000 }),
      low: fc.integer({ min: 1, max: 100 }),
      high: fc.integer({ min: 100, max: 900 }),
      months: shapes,
      off: fc.integer({ min: 0, max: 90 }).map((x) => x * 100),
      gapOff: fc.integer({ min: 0, max: 90 }).map((x) => x * 100),
      far: fc.integer({ min: 0, max: 100 }).map((x) => x * 100),
      event: fc.integer({ min: -90, max: 300 }).map((x) => x * 100),
      booked: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
      rounding: fc.constantFrom("none", "unit", "five", "nine"),
      currency: fc.constantFrom("EUR", "JPY", "TND"),
    });
    fc.assert(
      fc.property(arb, (a) => {
        const s = settings({
          baseMinor: a.base,
          minMinor: Math.max(1, Math.floor((a.base * a.low) / 100)),
          maxMinor: Math.ceil((a.base * a.high) / 100),
          monthBps: a.months,
          lastMinute: { offBps: a.off, days: 14 },
          gap: { offBps: a.gapOff, maxNights: 3, fitMinStay: true },
          farOut: { addBps: a.far, afterDays: 20 },
          events: [{ name: "Fair", from: day(5), to: day(9), bps: a.event, minStay: null }],
          demand: { upBps: 2_500, downBps: 1_200 },
          rounding: a.rounding,
        });
        const nights = a.booked.map((b, i) => night(i, { booked: b ? 1 : 0 }));
        const pace: PaceHistory = {
          nights: 300,
          points: [
            { lead: 0, bookedBps: 7_000 },
            { lead: 30, bookedBps: 2_500 },
          ],
        };
        for (const p of priceNights(s, nights, { today: TODAY, currency: a.currency, pace })) {
          expect(p.factors.reduce((sum, f) => sum + f.amountMinor, 0)).toBe(p.priceMinor);
          expect(Number.isSafeInteger(p.priceMinor)).toBe(true);
          expect(p.priceMinor).toBeGreaterThanOrEqual(s.minMinor!);
          expect(p.priceMinor).toBeLessThanOrEqual(s.maxMinor!);
          const taken = p.factors.filter(
            (f) => ["last_minute", "gap", "demand"].includes(f.key) && f.bps < 0 && !f.skipped,
          );
          expect(taken.length).toBeLessThanOrEqual(1);
          for (const f of p.factors.filter((x) => x.skipped)) {
            expect(f.amountMinor).toBe(0);
            expect(f.bps).toBeGreaterThanOrEqual(taken[0]!.bps);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("never asks less when the base price goes up", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 50_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 60 }),
        (base, more, lead) => {
          const at = (b: number) =>
            only(
              settings({
                baseMinor: b,
                minMinor: 500,
                maxMinor: 90_000,
                lastMinute: { offBps: 3_000, days: 14 },
                rounding: "nine",
              }),
              night(lead),
            ).priceMinor;
          expect(at(base + more)).toBeGreaterThanOrEqual(at(base));
        },
      ),
    );
  });
});

describe("discounts", () => {
  it("comes down gradually as the night gets close", () => {
    const rule = { offBps: 3_000, days: 15 };
    expect([15, 14, 10, 5, 1, 0].map((l) => lastMinuteBps(l, rule))).toEqual([
      0, 200, 1_000, 2_000, 2_800, 3_000,
    ]);
    expect(lastMinuteBps(-1, rule)).toBe(0);
  });

  it("takes the larger of two and says which one it left out", () => {
    const s = settings({
      lastMinute: { offBps: 2_000, days: 10 },
      gap: { offBps: 2_500, maxNights: 2, fitMinStay: false },
    });
    const nights = [night(1, { booked: 1 }), night(2), night(3, { booked: 1 }), night(4)];
    const p = only(s, nights[1]!, [night(0, { booked: 1 }), ...nights]);
    expect(p.priceMinor).toBe(7_500);
    expect(p.factors.slice(1)).toEqual([
      { key: "gap", bps: -2_500, amountMinor: -2_500, detail: { nights: 1 } },
      {
        key: "last_minute",
        bps: -1_600,
        amountMinor: 0,
        detail: { lead: 2, days: 10 },
        skipped: true,
      },
    ]);
  });

  it("stops at the minimum price and says so", () => {
    const p = only(settings({ lastMinute: { offBps: 9_000, days: 10 } }), night(0));
    expect(p.priceMinor).toBe(6_000);
    expect(p.factors.at(-1)).toMatchObject({ key: "floor", amountMinor: 5_000 });
  });

  it("caps a dear night at the maximum price", () => {
    const s = settings({
      events: [{ name: "New Year", from: day(3), to: day(3), bps: 40_000, minStay: 3 }],
    });
    const p = only(s, night(3));
    expect(p.priceMinor).toBe(30_000);
    expect(p.factors.at(-1)!.key).toBe("ceiling");
    expect([p.minStay, p.minStayReason]).toEqual([3, "event"]);
  });
});

describe("gaps between bookings", () => {
  it("finds a short hole, and leaves long ones and the open end alone", () => {
    const nights = [
      night(0),
      night(1, { booked: 1 }),
      night(2),
      night(3),
      night(4, { sellable: 0 }),
      night(5),
      night(6),
      night(7),
      night(8, { booked: 1 }),
      night(9),
    ];
    expect([...findGaps(nights, TODAY, 2)]).toEqual([
      [day(0), { from: day(0), nights: 1 }],
      [day(2), { from: day(2), nights: 2 }],
      [day(3), { from: day(2), nights: 2 }],
    ]);
  });

  it("shortens the minimum stay to fit, and puts it back when the hole is gone", () => {
    const s = settings({ gap: { offBps: 0, maxNights: 3, fitMinStay: true } });
    const hole = [
      night(10, { booked: 1 }),
      night(11, { minStay: 4 }),
      night(12, { minStay: 4 }),
      night(13, { booked: 1 }),
    ];
    const first = only(s, hole[1]!, hole);
    expect([first.minStay, first.minStayReason]).toEqual([2, "gap"]);
    // next run: the calendar says 2 and the engine remembers the 4
    const shortened = hole.map((n) => (n.booked ? n : { ...n, minStay: 2, usualMinStay: 4 }));
    expect(only(s, shortened[1]!, shortened).minStay).toBeNull();
    // the neighbour cancels
    const reopened = shortened.map((n) => ({ ...n, booked: 0 }));
    const back = only(s, reopened[1]!, reopened);
    expect([back.minStay, back.minStayReason]).toEqual([4, "usual"]);
  });

  it("accepts shorter stays close to arrival, never longer ones", () => {
    const s = settings({ shortStay: { withinDays: 7, nights: 2 } });
    expect(only(s, night(3, { minStay: 5 })).minStay).toBe(2);
    expect(only(s, night(3, { minStay: 1 })).minStay).toBeNull();
    expect(only(s, night(7, { minStay: 5 })).minStay).toBeNull();
  });
});

describe("demand", () => {
  // 100 past nights: 80 booked, half of those a month or more ahead
  const pace = paceHistory([
    { sellable: 40, leads: Array.from({ length: 40 }, () => 45) },
    { sellable: 40, leads: Array.from({ length: 40 }, () => 5) },
    { sellable: 20, leads: [] },
  ]);

  it("reads the usual booking curve from past nights", () => {
    expect(pace.nights).toBe(100);
    expect(expectedBps(pace, 0)).toBe(8_000);
    expect(expectedBps(pace, 5)).toBe(6_000); // between 3 days (80 %) and 7 days (40 %)
    expect(expectedBps(pace, 30)).toBe(4_000);
    expect(expectedBps(pace, 60)).toBe(0);
    expect(expectedBps(pace, 900)).toBe(0);
  });

  it("is a curve that only falls the further ahead you look", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            sellable: fc.integer({ min: 1, max: 5 }),
            leads: fc.array(fc.integer({ min: -3, max: 400 }), { maxLength: 5 }),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 400 }),
        (past, a, b) => {
          const h = paceHistory(past);
          const [near, far] = a <= b ? [a, b] : [b, a];
          expect(expectedBps(h, near)).toBeGreaterThanOrEqual(expectedBps(h, far));
          expect(expectedBps(h, near)).toBeLessThanOrEqual(10_000);
        },
      ),
    );
  });

  it("raises a night whose neighbours are selling faster than usual", () => {
    const nights = Array.from({ length: 15 }, (_, i) => night(33 + i, { booked: i === 7 ? 0 : 1 }));
    const signal = demandReader(nights, { ...ctx, pace })(day(40))!;
    expect([signal.booked, signal.sellable]).toEqual([14, 14]);
    expect(demandBps(signal, { upBps: 2_500, downBps: 1_200 })).toBe(2_500);
    const s = settings({ demand: { upBps: 2_500, downBps: 1_200 } });
    const p = priceNights(s, nights, { ...ctx, pace }).find((x) => x.date === day(40))!;
    expect(p.priceMinor).toBe(12_500);
    expect(p.factors.at(-1)).toMatchObject({ key: "demand", bps: 2_500 });
  });

  it("lowers a slow period, and says nothing without enough history", () => {
    const nights = Array.from({ length: 15 }, (_, i) => night(1 + i));
    const slow = demandReader(nights, { ...ctx, pace })(day(8))!;
    expect(demandBps(slow, { upBps: 2_500, downBps: 1_200 })).toBeLessThan(0);
    expect(demandReader(nights, ctx)(day(8))).toBeNull();
    expect(demandReader(nights, { ...ctx, pace: { ...pace, nights: 59 } })(day(8))).toBeNull();
  });

  it("listens to the account's other listings in the city", () => {
    const n = night(40);
    const nearby = new Map([[n.date, { sellable: 10, booked: 10 }]]);
    const signal = demandReader([n], { ...ctx, pace, nearby })(n.date)!;
    expect(signal.actualBps).toBe(10_000);
  });

  it("ignores a difference too small to mean anything", () => {
    const flat = { sellable: 100, booked: 44, actualBps: 4_400, expectedBps: 4_000 };
    expect(demandBps(flat, { upBps: 2_500, downBps: 1_200 })).toBe(0);
  });
});

describe("rounding", () => {
  it.each([
    [14_449, "EUR", "unit", 14_400],
    [14_450, "EUR", "unit", 14_500],
    [14_249, "EUR", "five", 14_000],
    [14_250, "EUR", "five", 14_500],
    [14_300, "EUR", "nine", 13_900],
    [14_400, "EUR", "nine", 14_900],
    [15_000, "EUR", "nine", 14_900],
    [120, "EUR", "nine", 900],
    [14_449, "JPY", "five", 14_450],
    [144_449, "TND", "unit", 144_000],
    [14_449, "EUR", "none", 14_449],
  ] as const)("%i %s to %s is %i", (minor, currency, rounding, out) => {
    expect(roundPrice(minor, currency, rounding)).toBe(out);
  });
});

describe("settings", () => {
  it("names the goal until a number is changed by hand", () => {
    expect(goalOf(GOAL_LEVERS.fill)).toBe("fill");
    expect(goalOf({ ...GOAL_LEVERS.fill, farOut: { addBps: 100, afterDays: 180 } })).toBeNull();
  });

  it("reads anything stored without ever producing an absurd price", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (raw) => {
        const s = parseSmartPricing(raw);
        expect(s.monthBps).toHaveLength(12);
        expect(s.weekdayBps).toHaveLength(7);
        expect(s.lastMinute.offBps).toBeLessThanOrEqual(9_000);
        expect(parseSmartPricing(JSON.parse(JSON.stringify(s)))).toEqual(s);
      }),
    );
    expect(parseSmartPricing({ baseMinor: -5, monthBps: [1], mode: "yolo" })).toMatchObject({
      mode: "off",
      baseMinor: null,
      monthBps: yearShape("flat"),
    });
  });

  it("says what is missing before it prices anything", () => {
    expect(settingsProblems(DEFAULT_SMART_PRICING)).toEqual([
      "base_missing",
      "min_missing",
      "max_missing",
    ]);
    expect(settingsProblems(settings({ minMinor: 12_000, maxMinor: 9_000 }))).toEqual([
      "min_above_base",
      "max_below_base",
    ]);
    expect(() => priceNights(DEFAULT_SMART_PRICING, [night(1)], ctx)).toThrow(/not set up/);
  });

  it("starts the year in July south of the equator", () => {
    expect(yearShape("beach", true)[0]).toBe(yearShape("beach")[6]);
  });

  it("checks an event", () => {
    const e = { name: "Fair", from: "2026-07-01", to: "2026-07-03", bps: 1_000, minStay: null };
    expect(validateEvent(e)).toEqual([]);
    expect(validateEvent({ ...e, name: " ", bps: 0 })).toEqual(["name", "change"]);
    expect(validateEvent({ ...e, to: "2026-06-01" })).toEqual(["order"]);
    expect(validateEvent({ ...e, to: "2027-06-01" })).toEqual(["long"]);
    expect(validateEvent({ ...e, from: "2026-02-30" })).toEqual(["dates"]);
  });
});

describe("learning a first set of numbers", () => {
  const year = Array.from({ length: 365 }, (_, i) => {
    const d = LocalDate.parse("2025-06-01").plusDays(i);
    const summer = d.month === 7 || d.month === 8;
    const weekend = d.dayOfWeek === 5 || d.dayOfWeek === 6;
    return { date: d.toString(), minor: (summer ? 20_000 : 10_000) * (weekend ? 1.2 : 1) };
  });

  it("reads base, season and weekend from sold nights", () => {
    const l = learnSettings({ sold: year, calendar: [], currency: "EUR" })!;
    expect(l).toMatchObject({ baseMinor: 10_000, source: "bookings", months: 12 });
    expect(l.monthBps[6]).toBe(20_000);
    expect(l.monthBps[0]).toBe(10_000);
    expect(l.weekdayBps).toEqual([10_000, 10_000, 10_000, 10_000, 12_000, 12_000, 10_000]);
    expect(l.minMinor).toBeLessThanOrEqual(l.baseMinor);
    expect(l.maxMinor).toBeGreaterThanOrEqual(24_000);
  });

  it("falls back to the calendar when little has sold, and to nothing when there is nothing", () => {
    const l = learnSettings({ sold: year.slice(0, 10), calendar: year, currency: "EUR" })!;
    expect(l.source).toBe("calendar");
    expect(learnSettings({ sold: [], calendar: [], currency: "EUR" })).toBeNull();
  });

  it("always yields settings that can price a night", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            i: fc.integer({ min: 0, max: 364 }),
            minor: fc.integer({ min: 1, max: 9_000_000 }),
          }),
          { minLength: 1, maxLength: 120 },
        ),
        (points) => {
          const list = points.map((p) => ({
            date: LocalDate.parse("2025-06-01").plusDays(p.i).toString(),
            minor: p.minor,
          }));
          const l = learnSettings({ sold: list, calendar: list, currency: "EUR" })!;
          expect(settingsProblems(settings(l))).toEqual([]);
        },
      ),
    );
  });
});

describe("looking back", () => {
  it("puts what happened next to what the rules would have asked, and claims nothing else", () => {
    const s = settings({ lastMinute: { offBps: 3_000, days: 15 } });
    const r = lookBack(
      s,
      [
        {
          date: "2026-03-01",
          sellable: 1,
          booked: 1,
          soldMinor: 9_000,
          askedMinor: 9_000,
          bookedLead: 40,
        },
        {
          date: "2026-03-02",
          sellable: 1,
          booked: 0,
          soldMinor: 0,
          askedMinor: 12_000,
          bookedLead: null,
        },
        {
          date: "2026-03-03",
          sellable: 0,
          booked: 0,
          soldMinor: 0,
          askedMinor: 12_000,
          bookedLead: null,
        },
      ],
      "EUR",
    );
    expect(r).toMatchObject({
      soldNights: 1,
      soldAverageMinor: 9_000,
      soldRulesAverageMinor: 10_000,
      emptyNights: 1,
      emptyAskedAverageMinor: 12_000,
      emptyRulesAverageMinor: 7_000,
      loweredNights: 1,
      loweredTotalMinor: 7_000,
    });
  });
});

describe("changing the calendar", () => {
  const nowIso = `${TODAY}T08:00:00.000Z`;
  const plan = (over: Partial<Parameters<typeof planSmartPrices>[0]> = {}) => {
    const nights = [night(1), night(2), night(3, { booked: 1 }), night(4)];
    return planSmartPrices({
      ratePlanId: "p1",
      nights: priceNights(settings(), nights, ctx),
      current: new Map<string, RestrictionValues>([
        [day(1), { rate: 9_000 }],
        [day(2), { rate: 10_000 }],
        [day(3), { rate: 9_000 }],
        [day(4), { rate: 8_000, minStay: 2 }],
      ]),
      handEditedAt: new Map(),
      keepSince: null,
      usualMinStay: new Map(),
      guardRails: {},
      nowIso,
      today: TODAY,
      ...over,
    });
  };

  it("changes only open nights whose price differs, and can undo every one", () => {
    const p = plan();
    expect(p.changes).toEqual([
      { ratePlanId: "p1", date: day(1), values: { rate: 10_000 } },
      { ratePlanId: "p1", date: day(4), values: { rate: 10_000 } },
    ]);
    expect(p.inverse.map((c) => c.values)).toEqual([{ rate: 9_000 }, { rate: 8_000 }]);
    expect(p.explanations.map((e) => e.date)).toEqual([day(1), day(4)]);
  });

  it("keeps a price typed after it took over, until the night is handed back", () => {
    const handEditedAt = new Map([
      [day(1), "2026-05-31T10:00:00Z"],
      [day(4), "2026-05-20T10:00:00Z"],
    ]);
    const keepSince = "2026-05-25T00:00:00Z";
    const p = plan({ handEditedAt, keepSince });
    expect(p.kept).toEqual([day(1)]);
    expect(p.changes.map((c) => c.date)).toEqual([day(4)]);
    const back = plan({ handEditedAt, keepSince, handBack: new Set([day(1)]) });
    expect(back.kept).toEqual([]);
    expect(back.changes.map((c) => c.date)).toEqual([day(1), day(4)]);
  });

  it("refuses a price outside the property's guard rails instead of bending it", () => {
    const p = plan({ guardRails: { ceilingMinor: 9_500 } });
    expect(p.changes).toEqual([]);
    expect(p.refused.map((r) => r.date)).toEqual([day(1), day(2), day(4)]);
    expect(p.refused[0]!.reason).toMatch(/above the ceiling/);
  });

  it("applies only the ticked nights", () => {
    expect(plan({ only: new Set([day(4)]) }).changes.map((c) => c.date)).toEqual([day(4)]);
  });
});
