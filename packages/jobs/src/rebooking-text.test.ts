import { describe, expect, it } from "vitest";
import { AUTOPILOT_LANGUAGES } from "@pms/core";
import { rebookingText, type RebookingFacts } from "./rebooking-text.js";

const facts: RebookingFacts = {
  language: "en-GB",
  guest: "Ana",
  property: "Chiado Loft",
  from: "2026-10-12",
  to: "2026-10-15",
  other: { title: "Alfama Studio", near: "same_town", city: "Lisbon", sleeps: 4 },
};

describe("rebookingText", () => {
  it("says what happened, whose mistake it is and what is on offer", () => {
    expect(rebookingText(facts)).toBe(
      [
        "Hello Ana,",
        "I am sorry to write with bad news. Chiado Loft was booked twice from Monday 12 October to Thursday 15 October, by you and by another guest. The mistake is ours, not yours.",
        "I am keeping Alfama Studio free for you on the same dates. It is in Lisbon too and sleeps 4. You would pay the price you already have. Would that suit you? If not, please tell me, and I will help you find another solution or cancel at no cost to you.",
      ].join("\n\n"),
    );
  });

  it("offers other dates when there is no other home", () => {
    const text = rebookingText({ ...facts, other: null });
    expect(text).toContain("Could you come on other dates?");
    expect(text).not.toContain("Alfama");
  });

  it("is complete in every language, wherever the other home is", () => {
    for (const language of AUTOPILOT_LANGUAGES)
      for (const near of ["same_house", "same_town", "elsewhere"] as const)
        for (const city of ["Lisbon", null]) {
          const text = rebookingText({
            ...facts,
            language,
            other: { ...facts.other!, near, city },
          });
          expect(text).toContain("Chiado Loft");
          expect(text).toContain("Alfama Studio");
          expect(text).toContain("4");
          expect(text).not.toMatch(/undefined|null| {2}/);
          // nobody reads 2026-10-12
          expect(text).not.toMatch(/\d{4}-\d{2}/);
        }
  });

  it("writes in English to a guest whose language we have no words for", () => {
    expect(rebookingText({ ...facts, language: "sv" })).toMatch(/^Hello Ana,/);
    expect(rebookingText({ ...facts, language: null, guest: "" })).toMatch(/^Hello,/);
    expect(rebookingText({ ...facts, language: "fr" })).toContain("du lundi 12 octobre au jeudi");
  });
});
