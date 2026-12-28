import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../../shared/local-date.js";
import {
  bookedShareAt,
  DEFAULT_SMART_PRICING,
  earnings,
  easterSunday,
  gapLengths,
  holidayNights,
  learnDemand,
  monthlyValue,
  orthodoxEaster,
  parseSmartPricing,
  planSmartPricing,
  priceNight,
  publicHolidays,
  sharedHolidays,
  replay,
  smartPricingProblems,
  type DemandNight,
  type SmartNight,
  type SmartPlanInput,
  type SmartPricingSettings,
} from "./index.js";

const d = (iso: string): LocalDate => LocalDate.parse(iso);
const days = (from: string, n: number): string[] =>
  Array.from({ length: n }, (_, k) => d(from).plusDays(k).toString());

/** A year of a place that is full and dear in August, quiet in January, and likes Saturdays. */
function history(from = "2025-12-01", n = 365, level = 10_000): DemandNight[] {
  return days(from, n).map((date, k) => {
    const x = d(date);
    const high = x.month >= 7 && x.month <= 8;
    const low = x.month <= 2;
    const weekend = x.dayOfWeek === 5 || x.dayOfWeek === 6;
    const sold = high ? 1 : weekend ? 1 : low ? (k % 3 === 0 ? 1 : 0) : k % 3 === 0 ? 0 : 1;
    const price = level + (high ? 5_000 : low ? -2_500 : 0) + (weekend ? 1_500 : 0);
    return { date, available: 1, sold, revenueMinor: sold * price };
  });
}
const leads = [
  { leadDays: 60, nights: 60 },
  { leadDays: 25, nights: 80 },
  { leadDays: 10, nights: 50 },
  { leadDays: 2, nights: 30 },
];
const model = learnDemand({ own: history(), others: [], leads });
const blank = learnDemand({ own: [], others: [], leads: [] });
const settings = (over: Partial<SmartPricingSettings> = {}): SmartPricingSettings => ({
  ...DEFAULT_SMART_PRICING,
  mode: "suggest",
  baseMinor: 10_000,
  ...over,
});
const night = (date: string, over: Partial<SmartNight> = {}): SmartNight => ({
  date,
  rateMinor: 10_000,
  minStay: 2,
  units: 1,
  sold: 0,
  blocked: 0,
  ...over,
});
const plan = (over: Partial<SmartPlanInput> = {}) =>
  planSmartPricing({
    ratePlanId: "rp",
    today: "2027-01-10",
    nowIso: "2027-01-10T09:00:00Z",
    currency: "EUR",
    rounding: "unit",
    country: "PT",
    settings: settings(),
    model,
    seasons: [],
    nights: days("2027-01-10", 200).map((x) => night(x)),
    market: new Map(),
    ...over,
  })!;

describe("holidays", () => {
  it("knows both Easters", () => {
    expect(easterSunday(2026).toString()).toBe("2026-04-05");
    expect(easterSunday(2027).toString()).toBe("2027-03-28");
    expect(easterSunday(2038).toString()).toBe("2038-04-25");
    expect(orthodoxEaster(2026).toString()).toBe("2026-04-12");
    expect(orthodoxEaster(2027).toString()).toBe("2027-05-02");
  });

  it("lists a country's holidays in order, including the ones that move", () => {
    const pt = publicHolidays("PT", "2027-01-01", "2027-12-31");
    expect(pt).toHaveLength(13);
    expect(pt.find((h) => h.code === "good_friday")?.date).toBe("2027-03-26");
    expect(pt.find((h) => h.code === "corpus_christi")?.date).toBe("2027-05-27");
    expect(pt.map((h) => h.date)).toEqual([...pt.map((h) => h.date)].sort());
    const us = publicHolidays("US", "2027-01-01", "2027-12-31");
    expect(us.find((h) => h.code === "thanksgiving")?.date).toBe("2027-11-25");
    expect(us.find((h) => h.code === "memorial_day")?.date).toBe("2027-05-31");
    const gb = publicHolidays("UK", "2027-01-01", "2027-12-31");
    expect(gb.find((h) => h.code === "may_bank_holiday")?.date).toBe("2027-05-03");
    expect(gb.find((h) => h.code === "summer_bank_holiday")?.date).toBe("2027-08-30");
  });

  it("marks the feasts that depend on the moon as approximate", () => {
    const tn = publicHolidays("Tunisia", "2026-01-01", "2026-12-31");
    const eid = tn.find((h) => h.code === "eid_al_fitr");
    expect(eid).toMatchObject({ date: "2026-03-20", approximate: true });
    expect(tn.find((h) => h.code === "eid_al_adha")?.date).toBe("2026-05-27");
  });

  it("adds Italy's 4 October only from 2026", () => {
    const has = (y: string) =>
      publicHolidays("IT", `${y}-01-01`, `${y}-12-31`).some((h) => h.code === "st_francis");
    expect(has("2025")).toBe(false);
    expect(has("2026")).toBe(true);
  });

  it("knows nothing about a country it has no list for, except New Year's Eve", () => {
    expect(publicHolidays("XX", "2027-01-01", "2027-12-31")).toEqual([]);
    const n = holidayNights(null, "2026-12-20", "2027-01-05");
    expect([...n.keys()].sort()).toEqual(["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
    expect(n.get("2026-12-31")?.bps).toBeGreaterThan(n.get("2026-12-30")!.bps);
  });

  it("stretches the weekend a holiday touches", () => {
    // 10 June 2027 is a Thursday: Wednesday to Saturday nights sell
    const n = holidayNights("PT", "2027-06-01", "2027-06-30");
    expect([...n.keys()].sort()).toEqual(["2027-06-09", "2027-06-10", "2027-06-11", "2027-06-12"]);
    expect(n.get("2027-06-11")).toMatchObject({ code: "national_day", date: "2027-06-10" });
  });
});

describe("learnDemand", () => {
  it("learns the season and the weekend from stays, and says whose they are", () => {
    expect(model.basis).toBe("own");
    expect(model.month[7]!).toBeGreaterThan(12_000);
    expect(model.month[0]!).toBeLessThan(9_000);
    expect(model.weekday[5]!).toBeGreaterThan(model.weekday[1]!);
    expect(model.averagePaidMinor).toBeGreaterThan(10_000);
  });

  it("claims no season without history, only a modest weekend", () => {
    expect(blank.basis).toBe("typical");
    expect(blank.month.every((m) => m === 10_000)).toBe(true);
    expect(blank.weekday[5]!).toBeGreaterThan(10_000);
    expect(blank.averagePaidMinor).toBeNull();
  });

  it("borrows the pattern of the host's other places for a new one, whatever their price level", () => {
    const fresh = learnDemand({
      own: [],
      others: [history("2025-12-01", 365, 9_000), history("2025-12-01", 365, 30_000)],
      leads,
    });
    expect(fresh.basis).toBe("portfolio");
    expect(fresh.month[7]!).toBeGreaterThan(11_000);
  });

  it("reads the season of a place priced flat all year from how full it is", () => {
    const flat = history().map((n) => ({ ...n, revenueMinor: n.sold * 10_000 }));
    const m = learnDemand({ own: flat, others: [], leads });
    expect(m.month[7]!).toBeGreaterThan(m.month[0]!);
  });

  it("slides between months without a cliff, for any indices", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 6_000, max: 16_000 }), { minLength: 12, maxLength: 12 }),
        fc.integer({ min: 0, max: 700 }),
        (months, k) => {
          const a = d("2026-01-01").plusDays(k);
          const gap = Math.abs(monthlyValue(months, a) - monthlyValue(months, a.plusDays(1)));
          // never more than the steepest month-to-month slope spread over 28 days
          expect(gap).toBeLessThanOrEqual(Math.ceil(10_000 / 28) + 1);
          const lo = Math.min(...months);
          const hi = Math.max(...months);
          expect(monthlyValue(months, a)).toBeGreaterThanOrEqual(lo);
          expect(monthlyValue(months, a)).toBeLessThanOrEqual(hi);
        },
      ),
    );
  });

  it("knows more is booked the closer the night, for any lead times", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            leadDays: fc.integer({ min: 0, max: 400 }),
            nights: fc.integer({ min: 0, max: 30 }),
          }),
        ),
        fc.integer({ min: 0, max: 400 }),
        (rows, k) => {
          const m = learnDemand({ own: [], others: [], leads: rows });
          expect(bookedShareAt(m, k)).toBeLessThanOrEqual(10_000);
          expect(bookedShareAt(m, k)).toBeGreaterThanOrEqual(bookedShareAt(m, k + 1));
          expect(bookedShareAt(m, 0)).toBe(10_000);
        },
      ),
    );
  });
});

describe("priceNight", () => {
  const base = {
    date: d("2027-08-14"),
    today: d("2027-06-14"),
    baseMinor: 10_000,
    currency: "EUR",
    model,
    settings: settings(),
    rounding: "unit" as const,
    units: 1,
    sold: 0,
  };

  it("explains every cent: the steps lead from the base price to the final one", () => {
    const p = priceNight(base);
    expect(p.steps[0]!.fromMinor).toBe(10_000);
    for (let k = 1; k < p.steps.length; k++)
      expect(p.steps[k]!.fromMinor).toBe(p.steps[k - 1]!.toMinor);
    expect(p.steps.at(-1)!.toMinor).toBe(p.priceMinor);
    expect(p.steps.map((s) => s.factor)).toEqual(expect.arrayContaining(["season", "weekday"]));
    expect(p.priceMinor % 100).toBe(0);
  });

  it("lets the host's own season replace what was learned", () => {
    const p = priceNight({ ...base, ownSeason: { name: "August", upliftBps: 3_000 } });
    expect(p.steps[0]).toMatchObject({ factor: "own_season", toMinor: 13_000 });
    expect(p.steps.some((s) => s.factor === "season" || s.factor === "holiday")).toBe(false);
  });

  it("says when a limit of the host's decided the price", () => {
    const floor = priceNight({ ...base, settings: settings({ minMinor: 30_000 }) });
    expect(floor).toMatchObject({ priceMinor: 30_000, rail: "floor" });
    expect(floor.steps.at(-1)!.factor).toBe("floor");
    const ceiling = priceNight({ ...base, settings: settings({ maxMinor: 9_000 }) });
    expect(ceiling).toMatchObject({ priceMinor: 9_000, rail: "ceiling" });
  });

  it("gets cheaper as an empty night approaches, and never dearer for being late", () => {
    const at = (k: number) =>
      priceNight({ ...base, today: base.date.minusDays(k), settings: settings() }).priceMinor;
    expect(at(0)).toBeLessThan(at(30));
    for (let k = 0; k < 60; k++) expect(at(k)).toBeLessThanOrEqual(at(k + 1));
  });

  it("raises the price when the nights around fill faster than usual, and lowers it when slower", () => {
    const none = priceNight(base).priceMinor;
    const hot = priceNight({ ...base, pace: { available: 70, sold: 45, usualMilli: 20_000 } });
    const cold = priceNight({ ...base, pace: { available: 70, sold: 4, usualMilli: 20_000 } });
    expect(hot.priceMinor).toBeGreaterThan(none);
    expect(cold.priceMinor).toBeLessThan(none);
    expect(hot.steps.find((s) => s.factor === "pace")?.params).toEqual({ booked: 64, usual: 29 });
  });

  it("asks more for the last room of a type", () => {
    const last = priceNight({ ...base, units: 3, sold: 2 });
    const first = priceNight({ ...base, units: 3, sold: 0 });
    expect(last.priceMinor).toBeGreaterThan(first.priceMinor);
    expect(last.steps.find((s) => s.factor === "rooms_left")?.params).toEqual({
      left: 1,
      units: 3,
    });
  });

  it("is brave or careful as the strategy says", () => {
    const late = { ...base, today: base.date.minusDays(2) };
    const by = (strategy: "fill" | "balanced" | "earn") =>
      priceNight({ ...late, settings: settings({ strategy }) }).priceMinor;
    expect(by("fill")).toBeLessThan(by("balanced"));
    expect(by("balanced")).toBeLessThan(by("earn"));
  });

  it("ignores a reason that is switched off", () => {
    const off = settings({
      factors: {
        season: false,
        weekday: false,
        holidays: false,
        pace: false,
        rooms: false,
        lead: false,
        gaps: false,
      },
    });
    expect(priceNight({ ...base, settings: off, gap: 1 })).toEqual({
      priceMinor: 10_000,
      rail: null,
      steps: [],
    });
  });

  it("never leaves the limits, whatever the night, and always stays an integer", () => {
    fc.assert(
      fc.property(
        fc.record({
          ahead: fc.integer({ min: 0, max: 720 }),
          baseMinor: fc.integer({ min: 500, max: 5_000_000 }),
          min: fc.option(fc.integer({ min: 100, max: 100_000 }), { nil: null }),
          spread: fc.option(fc.integer({ min: 0, max: 400_000 }), { nil: null }),
          units: fc.integer({ min: 1, max: 8 }),
          sold: fc.integer({ min: 0, max: 8 }),
          gap: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
          strategy: fc.constantFrom("fill" as const, "balanced" as const, "earn" as const),
          currency: fc.constantFrom("EUR", "TND", "JPY"),
          rounding: fc.constantFrom("none" as const, "unit" as const, "five" as const),
          current: fc.option(fc.integer({ min: 100, max: 500_000 }), { nil: null }),
          limitStep: fc.boolean(),
          pace: fc.option(
            fc.record({
              available: fc.integer({ min: 1, max: 200 }),
              sold: fc.integer({ min: 0, max: 200 }),
              usualMilli: fc.integer({ min: 0, max: 200_000 }),
            }),
            { nil: null },
          ),
        }),
        (x) => {
          const minMinor = x.min;
          const maxMinor = x.spread === null ? null : (x.min ?? 100) + x.spread;
          const p = priceNight({
            date: d("2027-01-10").plusDays(x.ahead),
            today: d("2027-01-10"),
            baseMinor: x.baseMinor,
            currency: x.currency,
            model,
            settings: settings({ minMinor, maxMinor, strategy: x.strategy }),
            rounding: x.rounding,
            units: x.units,
            sold: Math.min(x.sold, x.units),
            gap: x.gap,
            pace: x.pace,
            currentMinor: x.current,
            limitStep: x.limitStep,
          });
          expect(Number.isSafeInteger(p.priceMinor)).toBe(true);
          expect(p.priceMinor).toBeGreaterThan(0);
          if (minMinor !== null) expect(p.priceMinor).toBeGreaterThanOrEqual(minMinor);
          if (maxMinor !== null) expect(p.priceMinor).toBeLessThanOrEqual(maxMinor);
          let at = x.baseMinor;
          for (const s of p.steps) {
            expect(s.fromMinor).toBe(at);
            at = s.toMinor;
          }
          expect(at).toBe(p.priceMinor);
        },
      ),
    );
  });

  it("moves at most the largest daily step on autopilot", () => {
    const p = priceNight({
      ...base,
      currentMinor: 8_000,
      limitStep: true,
      settings: settings({ mode: "autopilot", maxStepBps: 1_000 }),
    });
    expect(p).toMatchObject({ priceMinor: 8_800, rail: "step" });
  });
});

describe("planSmartPricing", () => {
  it("leaves sold, blocked and hand-priced nights alone", () => {
    const p = plan({
      nights: [
        night("2027-01-10", { sold: 1 }),
        night("2027-01-11", { blocked: 1 }),
        night("2027-01-12", { handEditedAt: "2026-06-01T00:00:00Z", rateMinor: 45_000 }),
        night("2027-01-13", { rateMinor: 45_000 }),
      ],
    });
    expect(p.nights.map((n) => n.state)).toEqual(["sold", "closed", "hand", "move"]);
    expect(p.changes.map((c) => c.date)).toEqual(["2027-01-13"]);
    expect(p.summary).toMatchObject({ move: 1, down: 1, up: 0, hand: 1, sold: 1 });
  });

  it("takes over a hand-priced night once the hold is over", () => {
    const edited = night("2027-02-12", { handEditedAt: "2027-01-05T00:00:00Z", rateMinor: 45_000 });
    const after = (holdHours: number | null) =>
      plan({ settings: settings({ holdHours }), nights: [edited] }).nights[0]!.state;
    expect(after(null)).toBe("hand");
    expect(after(48)).toBe("move");
    expect(after(24 * 30)).toBe("hand");
  });

  it("does not bother the channels over a move under two percent", () => {
    const once = plan();
    const settled = plan({
      nights: once.nights.map((n) => night(n.date, { rateMinor: n.priceMinor, minStay: 1 })),
    });
    expect(settled.changes).toEqual([]);
    expect(settled.nights.every((n) => n.state === "steady")).toBe(true);
  });

  it("opens a short gap between two stays: cheaper, and bookable for exactly its length", () => {
    const nights = days("2027-02-01", 10).map((x, k) =>
      night(x, { sold: k === 4 || k === 5 ? 0 : 1 }),
    );
    expect([...gapLengths(nights).entries()]).toEqual([
      ["2027-02-05", 2],
      ["2027-02-06", 2],
    ]);
    const min3 = nights.map((n) => ({ ...n, minStay: 3 }));
    const p = plan({ nights: min3 });
    const gap = p.nights.find((n) => n.date === "2027-02-05")!;
    expect(gap.minStay).toBe(2);
    expect(gap.steps.some((s) => s.factor === "gap")).toBe(true);
    // the stay next to it is cancelled: the old minimum comes back
    const reopened = min3.map((n) => ({ ...n, sold: 0, minStay: 2, minStayBefore: 3 }));
    expect(plan({ nights: reopened }).changes.every((c) => c.values.minStay === 3)).toBe(true);
  });

  it("starts from what guests paid when the host set no base price, else from the calendar", () => {
    expect(plan({ settings: settings({ baseMinor: null }) }).baseFrom).toBe("paid");
    const fresh = plan({ settings: settings({ baseMinor: null }), model: blank });
    expect(fresh).toMatchObject({ baseFrom: "calendar", baseMinor: 10_000 });
    expect(
      planSmartPricing({
        ratePlanId: "rp",
        today: "2027-01-10",
        nowIso: "2027-01-10T09:00:00Z",
        currency: "EUR",
        rounding: "unit",
        country: null,
        settings: settings({ baseMinor: null }),
        model: blank,
        seasons: [],
        nights: [night("2027-01-10", { rateMinor: null })],
        market: new Map(),
      }),
    ).toBeNull();
  });

  it("uses the shortest of the host's seasons that cover a night", () => {
    const p = plan({
      seasons: [
        { name: "Winter", ranges: [{ from: "2027-01-01", to: "2027-03-01" }], upliftBps: -2_000 },
        { name: "Fair", ranges: [{ from: "2027-01-20", to: "2027-01-22" }], upliftBps: 5_000 },
      ],
    });
    const at = (x: string) => p.nights.find((n) => n.date === x)!.steps[0]!.params["name"];
    expect(at("2027-01-21")).toBe("Fair");
    expect(at("2027-01-25")).toBe("Winter");
  });

  it("can be undone exactly, for any calendar", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            rateMinor: fc.integer({ min: 1_000, max: 90_000 }),
            minStay: fc.integer({ min: 1, max: 7 }),
            sold: fc.integer({ min: 0, max: 1 }),
            hand: fc.boolean(),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        (xs) => {
          const nights = xs.map((x, k) =>
            night(d("2027-01-10").plusDays(k).toString(), {
              rateMinor: x.rateMinor,
              minStay: x.minStay,
              sold: x.sold,
              handEditedAt: x.hand ? "2027-01-09T00:00:00Z" : null,
            }),
          );
          const p = plan({ nights });
          const calendar = new Map(
            nights.map((n) => [n.date, { rate: n.rateMinor, minStay: n.minStay }]),
          );
          const before = JSON.stringify([...calendar]);
          for (const c of p.changes)
            calendar.set(c.date, { ...calendar.get(c.date)!, ...(c.values as object) });
          const touched = new Set(p.changes.map((c) => c.date));
          for (const n of nights)
            if (n.sold || n.handEditedAt) expect(touched.has(n.date)).toBe(false);
          for (const c of p.inverse)
            calendar.set(c.date, { ...calendar.get(c.date)!, ...(c.values as object) });
          expect(JSON.stringify([...calendar])).toBe(before);
        },
      ),
    );
  });
});

describe("settings", () => {
  it("reads anything into something safe", () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        const s = parseSmartPricing(x);
        expect(["off", "suggest", "autopilot"]).toContain(s.mode);
        expect(s.windowDays).toBeGreaterThanOrEqual(30);
      }),
    );
    expect(parseSmartPricing({ minMinor: -5, baseMinor: 1.5, holdHours: null })).toMatchObject({
      minMinor: null,
      baseMinor: null,
      holdHours: null,
    });
  });

  it("asks for a lowest price before autopilot may act", () => {
    expect(smartPricingProblems(settings({ mode: "autopilot" }))).toEqual(["autopilot_needs_min"]);
    expect(smartPricingProblems(settings({ minMinor: 20_000, maxMinor: 15_000 }))).toEqual([
      "min_above_max",
      "base_below_min",
    ]);
    expect(smartPricingProblems(settings({ mode: "autopilot", minMinor: 6_000 }))).toEqual([]);
  });
});

describe("replay and earnings", () => {
  it("gives a range whose careful end is never above the hopeful one", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            k: fc.integer({ min: 0, max: 80 }),
            lead: fc.integer({ min: 0, max: 200 }),
            paidMinor: fc.integer({ min: 2_000, max: 40_000 }),
          }),
          { minLength: 1, maxLength: 25 },
        ),
        (xs) => {
          const stays = xs.map((x) => {
            const date = d("2026-10-01").plusDays(x.k);
            return {
              date: date.toString(),
              bookedOn: date.minusDays(x.lead).toString(),
              paidMinor: x.paidMinor,
            };
          });
          const r = replay({
            currency: "EUR",
            rounding: "unit",
            country: "PT",
            settings: settings(),
            baseMinor: 10_000,
            model,
            units: 1,
            stays,
            empty: [{ date: "2026-10-03", offeredMinor: 20_000 }],
            market: {
              available: new Map(days("2026-09-28", 90).map((x) => [x, 3])),
              booked: stays,
            },
          });
          expect(r.carefulMinor).toBeLessThanOrEqual(r.hopefulMinor);
          expect(r.higher + r.lower + r.same).toBe(r.soldNights);
          expect(Number.isSafeInteger(r.carefulMinor)).toBe(true);
          expect(r.examples.length).toBeLessThanOrEqual(6);
        },
      ),
    );
  });

  it("counts both sides of what it earned", () => {
    expect(
      earnings([
        { date: "2027-01-01", baselineMinor: 10_000, priceMinor: 14_000, soldAfter: 1 },
        { date: "2027-01-02", baselineMinor: 10_000, priceMinor: 9_000, soldAfter: 2 },
        { date: "2027-01-03", baselineMinor: 10_000, priceMinor: 9_000, soldAfter: 0 },
        { date: "2027-01-04", baselineMinor: null, priceMinor: 9_000, soldAfter: 1 },
      ]),
    ).toEqual({
      nights: 3,
      aboveNights: 1,
      aboveMinor: 4_000,
      belowNights: 2,
      belowMinor: 2_000,
      netMinor: 2_000,
    });
  });
});

describe("sharedHolidays", () => {
  it("names a holiday once with every country that keeps it", () => {
    const xmas = sharedHolidays(["PT", "FR", "PT", null, "ZZ"], "2026-12-24", "2026-12-26");
    expect(xmas).toEqual([{ date: "2026-12-25", code: "christmas", countries: ["FR", "PT"] }]);
    const april = sharedHolidays(["PT", "FR"], "2027-04-20", "2027-04-30");
    expect(april).toEqual([expect.objectContaining({ date: "2027-04-25", countries: ["PT"] })]);
  });
  it("is empty without a country we know", () => {
    expect(sharedHolidays([null, "ZZ"], "2026-01-01", "2026-12-31")).toEqual([]);
  });
});
