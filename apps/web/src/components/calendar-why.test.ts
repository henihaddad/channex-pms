import { describe, expect, it } from "vitest";
import type { NightRules } from "@pms/core";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import type { CalendarLabels } from "./calendar-labels";
import { ruleMove, rulesOnNights, whyMinStay } from "./calendar-why";

const weekend: NightRules["steps"][number] = {
  name: "Weekends",
  kind: "weekday",
  adjustBps: 1200,
};
const gap: NightRules["steps"][number] = {
  name: "Gaps",
  kind: "gap",
  adjustBps: 0,
  minStay: 2,
};

describe("the mark on a night (spec 06 §6.5)", () => {
  it("says which way the rules moved the price, and only when they did", () => {
    const steps = [weekend];
    expect(ruleMove({ rate: 11_200 }, { base: { rate: 10_000 }, steps })).toBe("raised");
    expect(ruleMove({ rate: 9_000 }, { base: { rate: 10_000 }, steps })).toBe("lowered");
    // a limit held the price where it was, or only the minimum stay changed
    expect(ruleMove({ rate: 10_000 }, { base: { rate: 10_000 }, steps })).toBeNull();
    expect(ruleMove({ rate: 10_000 }, { base: { minStay: 3 }, steps: [gap] })).toBeNull();
    expect(ruleMove({ rate: 10_000 }, undefined)).toBeNull();
  });

  it("shows a lock on a price somebody keeps, whatever the rules had done to it", () => {
    expect(ruleMove({ rate: 11_200 }, { base: { rate: 10_000 }, steps: [], pinned: true })).toBe(
      "kept",
    );
    expect(ruleMove({ rate: 1 }, { base: {}, steps: [], pinned: true })).toBe("kept");
  });
});

describe("the reasons behind a selection", () => {
  it("counts the nights each rule prices, and none that a person priced since", () => {
    expect(
      rulesOnNights([
        { rules: { base: { rate: 10_000 }, steps: [weekend, gap] } },
        { rules: { base: { rate: 10_000 }, steps: [weekend] } },
        // the price was typed over: only the minimum stay is still a rule's
        { rules: { base: { minStay: 3 }, steps: [weekend, gap] } },
        { rules: undefined },
      ]),
    ).toEqual([{ name: "Weekends", adjustBps: 1200, nights: 2 }]);
  });

  it("names the rule behind a minimum stay, with the host's own", () => {
    const rules: NightRules = { base: { minStay: 3 }, steps: [gap] };
    const L = en.calendar as unknown as CalendarLabels;
    expect(whyMinStay({ minStay: 2 }, rules, L, "en")).toBe("Gaps · yours is 3 nights");
    expect(whyMinStay({ minStay: 2 }, rules, fr.calendar as unknown as CalendarLabels, "fr")).toBe(
      "Gaps · le vôtre est de 3 nuits",
    );
    expect(whyMinStay({ minStay: 3 }, rules, L, "en")).toBeNull();
    expect(whyMinStay({ minStay: 2 }, undefined, L, "en")).toBeNull();
  });
});
