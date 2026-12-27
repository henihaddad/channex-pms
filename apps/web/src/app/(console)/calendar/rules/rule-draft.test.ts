import { describe, expect, it } from "vitest";
import { RULE_TEMPLATES, ruleTemplate } from "@pms/core";
import { draftOf, readDraft, type RuleDraft, type RuleFields } from "./rule-draft";

const today = "2026-12-27";
const edit = (change: Partial<RuleDraft>): RuleDraft => ({
  ...draftOf(null, today),
  name: "Test",
  ...change,
});

describe("rule draft", () => {
  it("opening and saving a rule changes nothing", () => {
    for (const key of RULE_TEMPLATES) {
      const rule: RuleFields = { name: key, ...ruleTemplate(key, today), propertyIds: ["a"] };
      const back = readDraft(draftOf(rule, today));
      expect(back.problems).toEqual([]);
      expect(back.rule).toMatchObject(rule);
    }
  });

  it("keeps the season of a rule that has one", () => {
    const rule: RuleFields = {
      name: "Summer gaps",
      condition: {
        kind: "gap",
        maxNights: 2,
        during: { from: "2026-06-01", to: "2026-08-31", yearly: true },
      },
      action: { adjustBps: -750, minStay: null },
      propertyIds: null,
    };
    expect(readDraft(draftOf(rule, today))).toEqual({ rule, problems: [] });
  });

  it("points at each field that does not read", () => {
    const problems = (d: Partial<RuleDraft>) => readDraft(edit(d)).problems;
    expect(problems({ days: [] })).toEqual(["days"]);
    expect(problems({ kind: "lead_time", lead: { bound: "max", min: "", max: "" } })).toEqual([
      "lead_time",
    ]);
    expect(problems({ kind: "lead_time", lead: { bound: "between", min: "9", max: "3" } })).toEqual(
      ["lead_time"],
    );
    expect(problems({ kind: "gap", gap: "1.5" })).toEqual(["gap"]);
    expect(problems({ price: { way: "up", percent: "" } })).toEqual(["adjust"]);
    expect(problems({ price: { way: "down", percent: "0" } })).toEqual(["adjust"]);
    expect(problems({ price: { way: "down", percent: "95" } })).toEqual(["adjust"]);
    expect(problems({ price: { way: "same", percent: "" } })).toEqual(["nothing"]);
    expect(problems({ stay: { op: "atLeast", nights: "0" } })).toEqual(["min_stay"]);
    expect(problems({ everywhere: false, chosen: [] })).toEqual(["listings"]);
    expect(problems({ name: " " })).toEqual(["name"]);
  });

  it("reads a decimal comma and Arabic digits", () => {
    const bps = (percent: string) =>
      readDraft(edit({ price: { way: "down", percent } })).rule.action.adjustBps;
    expect(bps("7,5")).toBe(-750);
    expect(bps("١٢")).toBe(-1200);
    expect(readDraft(edit({ kind: "gap", gap: "٣" })).rule.condition).toMatchObject({
      maxNights: 3,
    });
  });

  it("an empty “only within” means any night", () => {
    const booked = { ...draftOf(null, today).booked, within: " " };
    expect(readDraft(edit({ kind: "occupancy", booked })).rule.condition).toMatchObject({
      withinDays: null,
    });
  });
});
