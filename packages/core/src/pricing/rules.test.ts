import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  RULE_TEMPLATES,
  baseOf,
  explainMinStay,
  explainPrice,
  gapsOf,
  inSpan,
  nightFacts,
  nightRules,
  planRules,
  priceCurve,
  priceNight,
  restoreCells,
  restoredBasis,
  roundingStep,
  ruleMatches,
  ruleProblems,
  ruleTemplate,
  rulesAfterEdit,
  simulateRules,
  winningRules,
  type NightFacts,
  type PricingRule,
  type RuleCell,
  type RuleCondition,
  type RulePlan,
} from "./rules.js";
import type { PricingGuardRails } from "./types.js";

const NOW = "2026-10-01T09:00:00Z";
const TODAY = "2026-10-01";
const P = "prop-1";

let seq = 0;
const rule = (condition: RuleCondition, over: Partial<PricingRule> = {}): PricingRule => ({
  id: `r${String(++seq)}`,
  version: 1,
  name: condition.kind,
  condition,
  action: { adjustBps: 1000, minStay: null },
  propertyIds: null,
  enabled: true,
  ...over,
});
const facts = (date: string, over: Partial<NightFacts> = {}): NightFacts => ({
  date,
  daysAhead: LocalDate.parse(TODAY).daysUntil(LocalDate.parse(date)),
  occupancyPct: { night: 0, around: 50, city: 50 },
  gap: null,
  ...over,
});
const noRails = { rails: {}, roundTo: 1 };
const weekend = (over: Partial<PricingRule> = {}) =>
  rule({ kind: "weekday", days: ["fr", "sa"] }, { name: "Weekend", ...over });
const lastMinute = (maxDays: number, adjustBps: number, over: Partial<PricingRule> = {}) =>
  rule(
    { kind: "lead_time", minDays: null, maxDays },
    { name: "Last minute", action: { adjustBps, minStay: null }, ...over },
  );

describe("which nights a rule speaks about (spec 06 §6.5)", () => {
  it("a yearly span repeats, and may cross New Year", () => {
    const xmas = { from: "2025-12-20", to: "2026-01-05", yearly: true };
    expect(inSpan("2026-12-24", xmas)).toBe(true);
    expect(inSpan("2027-01-05", xmas)).toBe(true);
    expect(inSpan("2027-01-06", xmas)).toBe(false);
    expect(inSpan("2026-12-19", xmas)).toBe(false);
    expect(inSpan("2027-12-24", { ...xmas, yearly: false })).toBe(false);
    const leap = { from: "2024-02-20", to: "2024-02-29", yearly: true };
    expect(inSpan("2027-02-28", leap)).toBe(true);
    expect(inSpan("2027-03-01", leap)).toBe(false);
  });

  it("weekday, lead time, occupancy and gap", () => {
    // 2026-10-02 is a Friday
    expect(ruleMatches(weekend(), facts("2026-10-02"))).toBe(true);
    expect(ruleMatches(weekend(), facts("2026-10-04"))).toBe(false);
    expect(ruleMatches(lastMinute(3, -1000), facts("2026-10-04"))).toBe(true);
    expect(ruleMatches(lastMinute(3, -1000), facts("2026-10-05"))).toBe(false);
    const busy = rule({
      kind: "occupancy",
      measure: "around",
      minPct: 80,
      maxPct: null,
      withinDays: 30,
    });
    const at = (around: number | null, date = "2026-10-20") =>
      facts(date, { occupancyPct: { night: 0, around, city: 0 } });
    expect(ruleMatches(busy, at(80))).toBe(true);
    expect(ruleMatches(busy, at(79))).toBe(false);
    expect(ruleMatches(busy, at(null))).toBe(false);
    expect(ruleMatches(busy, at(100, "2026-11-20"))).toBe(false);
    const gap = rule({ kind: "gap", maxNights: 2 });
    expect(ruleMatches(gap, facts("2026-10-10", { gap: { length: 2, left: 1 } }))).toBe(true);
    expect(ruleMatches(gap, facts("2026-10-10", { gap: { length: 3, left: 1 } }))).toBe(false);
    expect(ruleMatches(gap, facts("2026-10-10"))).toBe(false);
  });

  it("a rule can be kept to a part of the year, and off means off", () => {
    const summer = rule({
      kind: "weekday",
      days: ["fr", "sa"],
      during: { from: "2026-06-01", to: "2026-08-31", yearly: true },
    });
    expect(ruleMatches(summer, facts("2026-10-02"))).toBe(false);
    expect(ruleMatches(summer, facts("2027-07-02"))).toBe(true);
    expect(ruleMatches({ ...summer, enabled: false }, facts("2027-07-02"))).toBe(false);
  });
});

describe("one rule of each kind counts, the most precise one", () => {
  it("'within 3 days' beats 'within 14 days' whatever the order of the list", () => {
    const wide = lastMinute(14, -500);
    const near = lastMinute(3, -2000);
    for (const list of [
      [wide, near],
      [near, wide],
    ]) {
      expect(winningRules(list, facts("2026-10-02"), P).map((r) => r.id)).toEqual([near.id]);
      expect(winningRules(list, facts("2026-10-10"), P).map((r) => r.id)).toEqual([wide.id]);
    }
  });

  it("a rule for chosen properties beats one for all of them, and never leaks to others", () => {
    const all = weekend();
    const mine = weekend({ propertyIds: [P] });
    const other = weekend({ propertyIds: ["prop-2"] });
    expect(winningRules([all, other, mine], facts("2026-10-02"), P)).toEqual([mine]);
    expect(winningRules([all, other], facts("2026-10-02"), P)).toEqual([all]);
    expect(winningRules([other], facts("2026-10-02"), P)).toEqual([]);
  });

  it("two equal rules: the first in the list", () => {
    const a = weekend();
    const b = weekend();
    expect(winningRules([a, b], facts("2026-10-02"), P)).toEqual([a]);
    expect(winningRules([b, a], facts("2026-10-02"), P)).toEqual([b]);
  });
});

describe("the price of a night can be read back as a sum", () => {
  it("€120, weekend +10 % is €132, last minute −15 % is €112.20, shown as €112", () => {
    const r = priceNight(
      { rate: 12_000, minStay: 2 },
      facts("2026-10-02"),
      [lastMinute(5, -1500), weekend()],
      P,
      { rails: {}, roundTo: 100 },
    );
    expect(r.rate).toBe(11_200);
    expect(r.steps.map((s) => [s.name, s.adjustBps])).toEqual([
      ["Weekend", 1000],
      ["Last minute", -1500],
    ]);
    expect(r.minStay).toBe(2);
    expect(r.stopped).toBeNull();
  });

  it("stops at the lowest price, and says so", () => {
    const r = priceNight(
      { rate: 10_000, minStay: 1 },
      facts("2026-10-02"),
      [lastMinute(5, -5000)],
      P,
      {
        rails: { floorMinor: 8_000 },
        roundTo: 1,
      },
    );
    expect(r).toMatchObject({ rate: 8_000, stopped: "floor" });
  });

  it("stops at the highest price and at the largest change", () => {
    const up = (rails: PricingGuardRails) =>
      priceNight(
        { rate: 10_000, minStay: 1 },
        facts("2026-10-02"),
        [weekend({ action: { adjustBps: 9000, minStay: null } })],
        P,
        { rails, roundTo: 1 },
      );
    expect(up({ ceilingMinor: 15_000 })).toMatchObject({ rate: 15_000, stopped: "ceiling" });
    expect(up({ maxChangeBps: 2000 })).toMatchObject({ rate: 12_000, stopped: "max_change" });
    expect(up({ maxChangeBps: 2000, ceilingMinor: 11_000 })).toMatchObject({
      rate: 11_000,
      stopped: "ceiling",
    });
  });

  it("a rail stops a move, it never makes one", () => {
    // already below the lowest price: a discount must not raise it to the floor
    const down = priceNight(
      { rate: 6_000, minStay: 1 },
      facts("2026-10-02"),
      [lastMinute(5, -1000)],
      P,
      {
        rails: { floorMinor: 8_000 },
        roundTo: 1,
      },
    );
    expect(down).toMatchObject({ rate: 6_000, stopped: "floor" });
    const up = priceNight({ rate: 20_000, minStay: 1 }, facts("2026-10-02"), [weekend()], P, {
      rails: { ceilingMinor: 15_000 },
      roundTo: 1,
    });
    expect(up).toMatchObject({ rate: 20_000, stopped: "ceiling" });
  });

  it("minimum stay: the longest request wins, then a gap or a last-minute rule shortens it", () => {
    const season = rule(
      { kind: "dates", from: "2026-10-01", to: "2026-10-31", yearly: false },
      { action: { adjustBps: 0, minStay: { op: "atLeast", nights: 5 } } },
    );
    const base = { rate: 10_000, minStay: 2 };
    expect(priceNight(base, facts("2026-10-10"), [season], P, noRails).minStay).toBe(5);
    const gap = rule({ kind: "gap", maxNights: 3 }, { action: { adjustBps: 0, minStay: null } });
    const inGap = facts("2026-10-10", { gap: { length: 3, left: 2 } });
    const r = priceNight(base, inGap, [season, gap], P, noRails);
    expect(r.minStay).toBe(2);
    // a gap never asks for a longer stay than the night already accepted
    expect(priceNight({ rate: 1, minStay: 1 }, inGap, [gap], P, noRails).minStay).toBe(1);
    // the step that set the stay says so, a step that changed nothing is not shown
    const shown = priceNight({ rate: 10_000, minStay: 4 }, inGap, [gap], P, noRails);
    expect(shown.steps).toEqual([
      expect.objectContaining({ kind: "gap", adjustBps: 0, minStay: 2 }),
    ]);
  });

  it("rounds to whole units or fives, never past the price it started from", () => {
    expect(roundingStep("none", 2)).toBe(1);
    expect(roundingStep("unit", 2)).toBe(100);
    expect(roundingStep("five", 2)).toBe(500);
    expect(roundingStep("unit", 0)).toBe(1);
    const tiny = priceNight(
      { rate: 10_040, minStay: 1 },
      facts("2026-10-02"),
      [weekend({ action: { adjustBps: 10, minStay: null } })],
      P,
      { rails: {}, roundTo: 500 },
    );
    // 100.50 rounds to 100.00, which would be a cut under a rule that raises
    expect(tiny.rate).toBe(10_040);
  });
});

describe("facts about a night", () => {
  const night = (date: string, available: number) => ({ date, available });

  it("a gap is a run of free nights closed on both sides", () => {
    const g = gapsOf(
      [
        night("2026-10-01", 1), // tonight: nobody arrives yesterday, so this closes the gap
        night("2026-10-02", 0),
        night("2026-10-03", 1),
        night("2026-10-04", 1),
        night("2026-10-05", 0),
        night("2026-10-06", 1), // open towards the end: not a gap
      ],
      TODAY,
    );
    expect(Object.fromEntries(g)).toEqual({
      "2026-10-01": { length: 1, left: 1 },
      "2026-10-03": { length: 2, left: 2 },
      "2026-10-04": { length: 2, left: 1 },
    });
  });

  it("a hole in the calendar is not a booking", () => {
    expect(
      gapsOf([night("2026-10-01", 1), night("2026-10-03", 1), night("2026-10-04", 0)], TODAY).size,
    ).toBe(0);
  });

  it("every gap has a closed night on both sides, whatever the calendar", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 60 }), (free) => {
        const at = (i: number) => LocalDate.parse(TODAY).plusDays(i).toString();
        const nights = free.map((available, i) => night(at(i), available));
        const gaps = gapsOf(nights, TODAY);
        for (const [i, available] of free.entries()) {
          const g = gaps.get(at(i));
          if (available === 0) expect(g).toBeUndefined();
          if (!g) continue;
          const start = i - (g.length - g.left);
          expect(start === 0 || free[start - 1] === 0).toBe(true);
          expect(free[start + g.length]).toBe(0);
          for (let k = start; k < start + g.length; k++) expect(free[k]).toBeGreaterThan(0);
        }
      }),
    );
  });

  it("counts the property's night, the weeks around it and the city", () => {
    const property = new Map([
      ["2026-10-10", { sellable: 4, booked: 3 }],
      ["2026-10-11", { sellable: 4, booked: 1 }],
      ["2026-10-30", { sellable: 4, booked: 4 }],
    ]);
    const city = new Map([["2026-10-10", { sellable: 10, booked: 9 }]]);
    const [n] = nightFacts({
      today: TODAY,
      roomType: [{ date: "2026-10-10", sellable: 2, booked: 1, available: 1 }],
      property,
      city,
    });
    expect(n).toEqual({
      date: "2026-10-10",
      daysAhead: 9,
      occupancyPct: { night: 75, around: 50, city: 90 },
      gap: null,
    });
  });
});

// ---- the plan, as properties -----------------------------------------------------------------------

const conditionArb: fc.Arbitrary<RuleCondition> = fc.oneof(
  fc.record({
    kind: fc.constant("weekday" as const),
    days: fc.uniqueArray(fc.constantFrom("mo", "tu", "we", "th", "fr", "sa", "su"), {
      minLength: 1,
    }),
  }),
  fc.record({
    kind: fc.constant("lead_time" as const),
    minDays: fc.option(fc.integer({ min: 0, max: 10 })),
    maxDays: fc.option(fc.integer({ min: 10, max: 40 })),
  }),
  fc.record({
    kind: fc.constant("occupancy" as const),
    measure: fc.constantFrom("night", "around", "city"),
    minPct: fc.option(fc.integer({ min: 0, max: 50 })),
    maxPct: fc.option(fc.integer({ min: 50, max: 100 })),
    withinDays: fc.option(fc.integer({ min: 0, max: 40 })),
  }),
  fc.record({ kind: fc.constant("gap" as const), maxNights: fc.integer({ min: 1, max: 5 }) }),
  fc.record({
    kind: fc.constant("dates" as const),
    from: fc.constant("2026-10-05"),
    to: fc.constant("2026-10-15"),
    yearly: fc.boolean(),
  }),
);
const ruleArb: fc.Arbitrary<PricingRule> = fc.record({
  id: fc.uuid(),
  version: fc.integer({ min: 1, max: 9 }),
  name: fc.string({ minLength: 1, maxLength: 12 }),
  condition: conditionArb,
  action: fc.record({
    adjustBps: fc.integer({ min: -9000, max: 30_000 }),
    minStay: fc.option(
      fc.record({
        op: fc.constantFrom("atLeast" as const, "downTo" as const),
        nights: fc.integer({ min: 1, max: 14 }),
      }),
    ),
  }),
  propertyIds: fc.constantFrom(null, [P], ["elsewhere"]),
  enabled: fc.boolean(),
});
const railsArb = fc.record({
  floorMinor: fc.option(fc.integer({ min: 1, max: 20_000 })),
  ceilingMinor: fc.option(fc.integer({ min: 20_000, max: 90_000 })),
  maxChangeBps: fc.option(fc.integer({ min: 1, max: 20_000 })),
});
const calendarArb = fc.array(
  fc.record({
    rate: fc.integer({ min: 100, max: 80_000 }),
    minStay: fc.option(fc.integer({ min: 1, max: 7 }), { nil: undefined }),
    available: fc.integer({ min: 0, max: 2 }),
    booked: fc.integer({ min: 0, max: 2 }),
    doubles: fc.boolean(),
  }),
  { minLength: 1, maxLength: 30 },
);

function world(
  nights: ReadonlyArray<{
    rate: number;
    minStay?: number | undefined;
    available: number;
    booked: number;
    doubles: boolean;
  }>,
) {
  const at = (i: number) => LocalDate.parse(TODAY).plusDays(i).toString();
  const cells: RuleCell[] = nights.map((n, i) => ({
    ratePlanId: "rp",
    date: at(i),
    values: {
      rate: n.rate,
      ...(n.minStay === undefined ? {} : { minStay: n.minStay }),
      ...(n.doubles ? { rates: { 1: n.rate, 2: n.rate + 500 } } : {}),
    },
    basis: null,
  }));
  const inventory = nights.map((n, i) => ({
    date: at(i),
    sellable: n.available + n.booked,
    booked: n.booked,
    available: n.available,
  }));
  const property = new Map(inventory.map((n) => [n.date, n]));
  const f = new Map(
    nightFacts({ today: TODAY, roomType: inventory, property, city: property })
      .filter((x) => property.get(x.date)!.available > 0)
      .map((x) => [`rp|${x.date}`, x]),
  );
  return { cells, facts: f };
}
/** What the database does with a plan. */
function applyPlan(cells: readonly RuleCell[], plan: Pick<RulePlan, "changes" | "relabels">) {
  const by = new Map(cells.map((c) => [c.date, c]));
  for (const c of plan.changes) {
    const old = by.get(c.date)!;
    by.set(c.date, { ...old, values: { ...old.values, ...c.values }, basis: c.basis });
  }
  for (const r of plan.relabels) by.set(r.date, { ...by.get(r.date)!, basis: r.basis });
  return [...by.values()];
}
const plan = (
  w: ReturnType<typeof world>,
  rules: readonly PricingRule[],
  rails: PricingGuardRails,
  over: Partial<Parameters<typeof planRules>[0]> = {},
) =>
  planRules({
    propertyId: P,
    rules,
    cells: w.cells,
    facts: w.facts,
    railsFor: () => rails,
    roundTo: 100,
    holdHours: 48,
    nowIso: NOW,
    ...over,
  });
const prices = (cells: readonly RuleCell[]) =>
  cells.map((c) => [c.date, c.values.rate, c.values.minStay ?? 1, c.values.rates ?? null]);

describe("running the rules", () => {
  it("twice changes nothing the second time: rules never compound", () => {
    fc.assert(
      fc.property(calendarArb, fc.array(ruleArb, { maxLength: 8 }), railsArb, (n, rules, rails) => {
        const w = world(n);
        const first = applyPlan(w.cells, plan(w, rules, rails));
        const second = plan({ ...w, cells: first }, rules, rails);
        expect(second.changes).toEqual([]);
        expect(second.relabels).toEqual([]);
      }),
    );
  });

  it("another set of rules starts from the night's own price, not from the last rule's", () => {
    fc.assert(
      fc.property(
        calendarArb,
        fc.array(ruleArb, { maxLength: 6 }),
        fc.array(ruleArb, { maxLength: 6 }),
        railsArb,
        (n, a, b, rails) => {
          const w = world(n);
          const viaA = applyPlan(w.cells, plan(w, a, rails));
          const then = applyPlan(viaA, plan({ ...w, cells: viaA }, b, rails));
          const direct = applyPlan(w.cells, plan(w, b, rails));
          expect(prices(then)).toEqual(prices(direct));
        },
      ),
    );
  });

  it("switching off gives every night its own price back", () => {
    fc.assert(
      fc.property(calendarArb, fc.array(ruleArb, { maxLength: 8 }), railsArb, (n, rules, rails) => {
        const w = world(n);
        const priced = applyPlan(w.cells, plan(w, rules, rails));
        const back = applyPlan(priced, { changes: restoreCells(priced), relabels: [] });
        expect(prices(back)).toEqual(prices(w.cells));
        expect(back.every((c) => c.basis === null)).toBe(true);
      }),
    );
  });

  it("never crosses a rail it was not already across, and never sells below zero", () => {
    fc.assert(
      fc.property(calendarArb, fc.array(ruleArb, { maxLength: 8 }), railsArb, (n, rules, rails) => {
        const w = world(n);
        for (const c of plan(w, rules, rails).changes) {
          expect(Number.isInteger(c.after.rate)).toBe(true);
          expect(c.after.rate).toBeGreaterThanOrEqual(0);
          if (rails.floorMinor != null)
            expect(c.after.rate).toBeGreaterThanOrEqual(Math.min(c.baseRate, rails.floorMinor));
          if (rails.ceilingMinor != null)
            expect(c.after.rate).toBeLessThanOrEqual(Math.max(c.baseRate, rails.ceilingMinor));
          if (rails.maxChangeBps != null)
            expect(Math.abs(c.after.rate - c.baseRate)).toBeLessThanOrEqual(
              Math.ceil((c.baseRate * rails.maxChangeBps) / 10_000),
            );
          expect(c.after.minStay).toBeGreaterThanOrEqual(1);
        }
      }),
    );
  });

  it("leaves sold-out and closed nights alone", () => {
    const w = world([
      { rate: 10_000, available: 0, booked: 1, doubles: false },
      { rate: 10_000, available: 1, booked: 0, doubles: false },
    ]);
    w.cells[1]!.values.stopSell = true;
    expect(plan(w, [lastMinute(30, -2000)], {}).changes).toEqual([]);
  });

  it("a hand-edited night is left alone for the hold, and a pinned one for good (YR-5)", () => {
    const w = world([{ rate: 10_000, available: 1, booked: 0, doubles: false }]);
    const rules = [lastMinute(30, -2000)];
    const key = `rp|${TODAY}`;
    const edited = (iso: string) =>
      plan(w, rules, {}, { manualEditedAt: new Map([[key, iso]]), holdHours: 48 });
    expect(edited("2026-09-30T10:00:00Z")).toMatchObject({ held: 1, changes: [] });
    expect(edited("2026-09-28T10:00:00Z").changes).toHaveLength(1);
    // no hold at all, or a price by hand that stays for good
    const held = (holdHours: number | null, iso: string) =>
      plan(w, rules, {}, { manualEditedAt: new Map([[key, iso]]), holdHours }).held;
    expect(held(0, "2026-10-01T08:59:00Z")).toBe(0);
    expect(held(null, "2020-01-01T00:00:00Z")).toBe(1);
    w.cells[0]!.basis = { base: {}, steps: [], pinned: true };
    expect(plan(w, rules, {})).toMatchObject({ held: 1, changes: [] });
  });

  it("a night no rule speaks about any more goes back to its own price", () => {
    const w = world([{ rate: 10_000, minStay: 2, available: 1, booked: 0, doubles: true }]);
    const priced = applyPlan(w.cells, plan(w, [lastMinute(30, -2000)], {}));
    expect(priced[0]!.values).toEqual({ rate: 8_000, minStay: 2, rates: { 1: 8_000, 2: 8_400 } });
    const back = plan({ ...w, cells: priced }, [], {});
    expect(back.changes).toEqual([
      expect.objectContaining({
        values: { rate: 10_000, rates: { 1: 10_000, 2: 10_500 } },
        basis: null,
      }),
    ]);
  });

  it("a renamed rule updates the explanation without touching a channel", () => {
    const w = world([{ rate: 10_000, available: 1, booked: 0, doubles: false }]);
    const r = lastMinute(30, -2000);
    const priced = applyPlan(w.cells, plan(w, [r], {}));
    const again = plan({ ...w, cells: priced }, [{ ...r, name: "Quick sale", version: 2 }], {});
    expect(again.changes).toEqual([]);
    expect(again.relabels[0]!.basis.steps[0]).toMatchObject({ name: "Quick sale", version: 2 });
  });

  it("adds up what it raised, lowered and stopped", () => {
    const w = world([
      { rate: 10_000, available: 1, booked: 0, doubles: false }, // Thursday 1 October
      { rate: 10_000, available: 1, booked: 0, doubles: false }, // Friday
    ]);
    const p = plan(
      w,
      [weekend({ action: { adjustBps: 5000, minStay: null } }), lastMinute(0, -1000)],
      { ceilingMinor: 12_000 },
    );
    expect(p).toMatchObject({
      raised: 1,
      lowered: 1,
      priced: 2,
      upliftMinor: 1_000,
      stopped: { ceiling: 1, floor: 0, max_change: 0 },
    });
  });

  it("the preview draws exactly what a run then writes", () => {
    fc.assert(
      fc.property(calendarArb, fc.array(ruleArb, { maxLength: 8 }), railsArb, (n, rules, rails) => {
        const w = world(n);
        const input = {
          propertyId: P,
          rules,
          cells: w.cells,
          facts: w.facts,
          railsFor: () => rails,
          roundTo: 100,
          manualEditedAt: new Map([[`rp|${TODAY}`, NOW]]),
          holdHours: 48,
          nowIso: NOW,
        };
        const curve = priceCurve(input, "rp");
        const written = applyPlan(w.cells, planRules(input));
        expect(curve.map((c) => [c.date, c.rate, c.minStay])).toEqual(
          written.map((c) => [c.date, c.values.rate, c.values.minStay ?? 1]),
        );
        for (const c of curve) {
          // a night left alone, or moved by nothing, has nothing to explain
          if (c.kept || (c.rate === c.own && c.minStay === c.ownMinStay))
            expect(c.steps).toEqual([]);
          if (c.kept === "closed") expect(w.facts.has(`rp|${c.date}`)).toBe(false);
        }
        expect(priceCurve(input, "another plan")).toEqual([]);
      }),
    );
  });

  it("reads the price under the rules from the night itself", () => {
    expect(
      baseOf({
        values: { rate: 13_200, minStay: 1 },
        basis: { base: { rate: 12_000 }, steps: [] },
      }),
    ).toEqual({ rate: 12_000, rates: null, minStay: 1 });
  });
});

describe("why this price", () => {
  const values = { rate: 11_200, minStay: 1 };
  const step = (name: string, adjustBps: number, minStay?: number) => ({
    ruleId: name,
    version: 1,
    name,
    kind: "weekday" as const,
    adjustBps,
    ...(minStay === undefined ? {} : { minStay }),
  });

  it("starts from the night's own price and ends at the one on sale", () => {
    const steps = [step("Weekend", 1000), step("Late", -1500, 1), step("Short stays", 0, 1)];
    expect(explainPrice(values, { base: { rate: 12_000, minStay: 3 }, steps })).toEqual({
      base: 12_000,
      steps: [
        { name: "Weekend", kind: "weekday", adjustBps: 1000, amount: 13_200 },
        { name: "Late", kind: "weekday", adjustBps: -1500, amount: 11_220 },
      ],
      final: 11_200,
      stopped: null,
    });
    expect(explainMinStay(values, { base: { minStay: 3 }, steps })).toEqual({
      base: 3,
      final: 1,
      by: "Late",
    });
  });

  it("says nothing about a price a person set", () => {
    expect(explainPrice(values, null)).toBeNull();
    // the minimum stay is still a rule's, the price was typed since
    expect(explainPrice(values, { base: { minStay: 3 }, steps: [] })).toBeNull();
    expect(explainMinStay(values, { base: { rate: 1 }, steps: [] })).toBeNull();
  });
});

describe("what the calendar carries with a night", () => {
  const basis = {
    base: { rate: 10_000, rates: { "2": 10_000 }, minStay: 3 },
    steps: [
      {
        ruleId: "a",
        version: 4,
        name: "Late",
        kind: "lead_time" as const,
        adjustBps: -1000,
        minStay: 1,
      },
    ],
    stopped: "floor" as const,
  };

  it("keeps the reasons and leaves the references behind", () => {
    const carried = nightRules(basis);
    expect(carried).toEqual({
      base: { rate: 10_000, minStay: 3 },
      steps: [{ name: "Late", kind: "lead_time", adjustBps: -1000, minStay: 1 }],
      stopped: "floor",
    });
    expect(nightRules(null)).toBeUndefined();
    // both explain a night the same way
    const values = { rate: 9_000, minStay: 1 };
    expect(explainPrice(values, carried)).toEqual(explainPrice(values, basis));
    expect(explainMinStay(values, carried)).toEqual(explainMinStay(values, basis));
  });

  it("forgets the reason for whatever a person writes, and only that", () => {
    const carried = nightRules(basis);
    expect(rulesAfterEdit(carried, { rate: 8_000 })).toEqual({
      base: { minStay: 3 },
      steps: carried!.steps,
    });
    expect(rulesAfterEdit(carried, { minStay: 2 })).toEqual({ ...carried, base: { rate: 10_000 } });
    expect(rulesAfterEdit(carried, { stopSell: true })).toEqual(carried);
    expect(rulesAfterEdit(carried, { rate: 8_000, minStay: 2 })).toBeUndefined();
    expect(rulesAfterEdit({ ...carried!, pinned: true }, { rate: 1, minStay: 2 })).toEqual({
      base: {},
      steps: carried!.steps,
      pinned: true,
    });
  });
});

describe("undoing somebody's edit on a night the rules price", () => {
  const ruled = {
    base: { rate: 10_000, minStay: 3 },
    steps: [
      {
        ruleId: "a",
        version: 1,
        name: "Late",
        kind: "lead_time" as const,
        adjustBps: -1000,
        minStay: 1,
      },
    ],
    stopped: "floor" as const,
  };

  it("gives back the price's basis and leaves a minimum stay changed since", () => {
    // the price was typed over, then the minimum stay too; only the price edit is undone
    expect(restoredBasis(ruled, null, ["rate"])).toEqual({
      base: { rate: 10_000 },
      steps: ruled.steps,
      stopped: "floor",
    });
    // the minimum stay was still a rule's: it stays one
    expect(restoredBasis(ruled, { base: { minStay: 3 }, steps: ruled.steps }, ["rate"])).toEqual(
      ruled,
    );
    expect(restoredBasis(ruled, null, ["minStay"])).toEqual({
      base: { minStay: 3 },
      steps: ruled.steps,
    });
  });

  it("a night that was nobody's rule goes back to being one, and a pinned night stays pinned", () => {
    expect(restoredBasis(null, ruled, ["rate", "minStay"])).toBeNull();
    expect(restoredBasis(undefined, ruled, ["rate"])).toEqual({
      base: { minStay: 3 },
      steps: ruled.steps,
    });
    expect(restoredBasis(null, { base: {}, steps: [], pinned: true }, ["rate"])).toEqual({
      base: {},
      steps: [],
      pinned: true,
    });
  });
});

describe("looking back before switching on (YR-3)", () => {
  it("prices each sold night with what was known when it was booked", () => {
    const busy = rule(
      { kind: "occupancy", measure: "around", minPct: 50, maxPct: null, withinDays: null },
      { action: { adjustBps: 1000, minStay: null } },
    );
    const sellable = new Map([
      ["2026-09-10", 1],
      ["2026-09-11", 1],
      ["2026-09-12", 1],
    ]);
    const r = simulateRules({
      propertyId: P,
      rules: [busy, lastMinute(0, -2000)],
      sold: [
        { date: "2026-09-10", amountMinor: 10_000, bookedOn: "2026-08-01" },
        { date: "2026-09-11", amountMinor: 10_000, bookedOn: "2026-08-02" },
        // booked last, when two of the three nights around were already taken
        { date: "2026-09-12", amountMinor: 10_000, bookedOn: "2026-08-03" },
      ],
      sellable,
      rails: {},
      roundTo: 1,
    });
    expect(r).toMatchObject({ soldNights: 3, changed: 1, raisedMinor: 1_000, loweredMinor: 0 });
    expect(r.emptyNights).toBe(0);
  });

  it("counts the empty nights it would have offered for less, without inventing income", () => {
    const r = simulateRules({
      propertyId: P,
      rules: [lastMinute(3, -2000)],
      sold: [],
      sellable: new Map([
        ["2026-09-10", 1],
        ["2026-09-11", 2],
      ]),
      rails: {},
      roundTo: 1,
    });
    expect(r).toEqual({
      soldNights: 0,
      changed: 0,
      raisedMinor: 0,
      loweredMinor: 0,
      emptyNights: 3,
      emptyOffered: 3,
      emptyAverageCutBps: 2000,
    });
  });
});

describe("a rule somebody typed", () => {
  it("ready-made rules are valid", () => {
    for (const t of RULE_TEMPLATES)
      expect(ruleProblems({ name: t, ...ruleTemplate(t, TODAY) })).toEqual([]);
  });

  it("says what is wrong", () => {
    const check = (condition: RuleCondition, adjustBps = 1000, name = "x") =>
      ruleProblems({ name, condition, action: { adjustBps, minStay: null } });
    expect(check({ kind: "weekday", days: [] })).toEqual(["days"]);
    expect(check({ kind: "weekday", days: ["mo"] }, 0)).toEqual(["nothing"]);
    expect(check({ kind: "weekday", days: ["mo"] }, 1000, " ")).toEqual(["name"]);
    expect(check({ kind: "weekday", days: ["mo"] }, 30_001)).toEqual(["adjust"]);
    expect(check({ kind: "weekday", days: ["mo"] }, 10.5)).toEqual(["adjust"]);
    expect(check({ kind: "lead_time", minDays: null, maxDays: null })).toEqual(["lead_time"]);
    expect(check({ kind: "lead_time", minDays: 9, maxDays: 3 })).toEqual(["lead_time"]);
    expect(
      check({ kind: "occupancy", measure: "night", minPct: 101, maxPct: null, withinDays: null }),
    ).toEqual(["occupancy"]);
    expect(check({ kind: "dates", from: "2026-02-30", to: "2026-03-01", yearly: true })).toEqual([
      "dates",
    ]);
    expect(check({ kind: "dates", from: "2026-03-02", to: "2026-03-01", yearly: false })).toEqual([
      "dates",
    ]);
    // a gap rule without a discount still shortens the stay, so it does something
    expect(check({ kind: "gap", maxNights: 2 }, 0)).toEqual([]);
    expect(check({ kind: "gap", maxNights: 0 }, 0)).toEqual(["gap"]);
  });
});
