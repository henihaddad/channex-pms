import { describe, expect, it } from "vitest";
import { priceCurve, type PricingRule } from "@pms/core";
import * as fc from "fast-check";
import {
  groupByReason,
  groupNights,
  previewRule,
  ruleEffect,
  ruleInput,
  type PreviewPlan,
} from "./smart-pricing";

const night = (date: string, after = 13_400, names = ["Weekend"], ratePlanId = "a") => ({
  ratePlanId,
  date,
  before: { rate: 12_000, minStay: 1 },
  after: { rate: after, minStay: 1 },
  names,
});

describe("reading a list of changed nights", () => {
  it("puts neighbours that change for the same reason on one line, across a month", () => {
    const groups = groupNights([
      night("2027-02-01"),
      night("2027-01-30", 13_500),
      night("2027-01-31"),
      night("2027-02-03"),
    ]);
    expect(groups.map((g) => [g.from, g.to, g.nights, g.after])).toEqual([
      ["2027-01-30", "2027-02-01", 3, { low: 13_400, high: 13_500 }],
      ["2027-02-03", "2027-02-03", 1, { low: 13_400, high: 13_400 }],
    ]);
    expect(groups[0]).toMatchObject({ upliftMinor: 4_300, changeBps: 1194 });
  });

  it("keeps two plans, two reasons and two minimum stays apart", () => {
    const groups = groupNights([
      night("2027-01-01", 13_400, ["Weekend"], "b"),
      night("2027-01-01"),
      night("2027-01-02", 13_400, ["Weekend", "Last minute"]),
      {
        ...night("2027-01-03", 13_400, ["Weekend", "Last minute"]),
        after: { rate: 1, minStay: 2 },
      },
    ]);
    expect(groups).toHaveLength(4);
    expect(groupNights([])).toEqual([]);
  });

  it("sums a review up per reason, most nights first", () => {
    const reasons = groupByReason([
      night("2027-01-01"),
      night("2027-01-02"),
      night("2027-01-08"),
      night("2027-01-03", 10_800, ["Last minute"]),
      night("2027-01-04", 12_000, []),
    ]);
    expect(reasons.map((r) => [r.names, r.nights, r.groups.length, r.upliftMinor])).toEqual([
      [["Weekend"], 3, 2, 4_200],
      [["Last minute"], 1, 1, -1_200],
      [[], 1, 1, 0],
    ]);
    expect(reasons[1]!.changeBps).toBe(-1000);
  });

  it("loses no night and no cent, whatever the order", () => {
    const change = fc.record({
      ratePlanId: fc.constantFrom("a", "b"),
      day: fc.integer({ min: 0, max: 40 }),
      before: fc.integer({ min: 1, max: 100_000 }),
      after: fc.integer({ min: 1, max: 100_000 }),
      names: fc.subarray(["Weekend", "Season", "Gap"]),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(change, { selector: (c) => `${c.ratePlanId}|${String(c.day)}` }),
        (list) => {
          const nights = list.map((c) => ({
            ratePlanId: c.ratePlanId,
            date: new Date(Date.UTC(2027, 0, 1 + c.day)).toISOString().slice(0, 10),
            before: { rate: c.before, minStay: 1 },
            after: { rate: c.after, minStay: 1 },
            names: c.names,
          }));
          const uplift = list.reduce((n, c) => n + c.after - c.before, 0);
          for (const lines of [groupNights(nights), groupByReason(nights)]) {
            expect(lines.reduce((n, g) => n + g.nights, 0)).toBe(list.length);
            expect(lines.reduce((n, g) => n + g.upliftMinor, 0)).toBe(uplift);
          }
        },
      ),
    );
  });
});

describe("what one rule does", () => {
  const rule = (id: string, days: "fr" | "sa", adjustBps: number): PricingRule => ({
    id,
    version: 1,
    name: id,
    condition: { kind: "weekday", days: [days] },
    action: { adjustBps, minStay: null },
    propertyIds: null,
    enabled: true,
  });
  // Thursday 31 December 2026 to Saturday 2 January 2027
  const plan: PreviewPlan = {
    propertyId: "p",
    title: "Loft",
    currency: "EUR",
    ratePlanId: "a",
    planTitle: "Standard",
    roundTo: 100,
    rails: {},
    holdHours: 48,
    nowIso: "2026-12-31T09:00:00Z",
    nights: ["2026-12-31", "2027-01-01", "2027-01-02"].map((date, i) => ({
      date,
      values: { rate: 10_000 },
      basis: null,
      facts: {
        date,
        daysAhead: i,
        occupancyPct: { night: 0, around: 0, city: 0 },
        gap: null,
      },
      editedAt: null,
    })),
  };
  it("is measured against the same nights without it", () => {
    const friday = rule("friday", "fr", 1000);
    const saturday = rule("saturday", "sa", 5000);
    const at = (rules: PricingRule[]) => priceCurve(ruleInput(plan, rules), "a");
    expect(ruleEffect(at([friday]), at([friday, saturday]), "saturday")).toEqual({
      nights: 1,
      averageBps: 5000,
      upliftMinor: 5_000,
      minStayNights: 0,
      stopped: 0,
    });
    expect(ruleEffect(at([]), at([]), "saturday").nights).toBe(0);
  });

  it("previews a rule next to the others, and says when another one counts instead", () => {
    const wide = {
      ...rule("wide", "fr", 1000),
      condition: { kind: "weekday" as const, days: ["fr" as const, "sa" as const] },
    };
    const p = previewRule(plan, [rule("friday", "fr", 2000)], wide);
    expect(p.groups.map((g) => [g.from, g.before.low, g.after.high])).toEqual([
      ["2027-01-02", 10_000, 11_000],
    ]);
    expect(p.beaten).toEqual({ name: "friday", nights: 1 });
    expect(p.effect).toMatchObject({ nights: 1, averageBps: 1000, upliftMinor: 1_000 });
    const elsewhere = previewRule(plan, [], { ...wide, propertyIds: ["other"] });
    expect(elsewhere).toMatchObject({ forListing: false, beaten: null, groups: [] });
  });
});
