import { describe, expect, it } from "vitest";
import type { GuideSection, PropertyGuide } from "../guides/types.js";
import { triage } from "../triage/service.js";
import { answerAsks, type AnswerInput } from "./answers.js";
import { gapKey, gapsIn } from "./gaps.js";

/** Spec 09 §9.2c: what guests ask about and nobody has written down, line by line. */
const section = (kind: GuideSection["kind"], body: string): GuideSection => ({
  ...{ kind, body, fields: {}, sensitive: false },
});
const guide = (...sections: GuideSection[]): PropertyGuide => ({
  ...{ propertyId: "p", locale: "en", published: true, updatedAt: "", sections },
});
const nothing: Omit<AnswerInput, "asks"> = {
  ...{ stay: null, guide: null, accessOpen: true, wayIn: null, address: null, house: {} },
  phrases: { greeting: "Hi,", closing: "", network: "Network", password: "Password" } as never,
};
const missing = (said: string, over: Partial<typeof nothing> = {}) =>
  gapsIn(answerAsks({ ...nothing, ...over, asks: triage([said]).asks })).map(gapKey);

describe("what is written nowhere", () => {
  it("is the thing they asked about, or the whole part of the guide", () => {
    expect(missing("Is there an iron?")).toEqual(["guide:amenities:iron:"]);
    expect(missing("Where can we park?")).toEqual(["guide:parking::"]);
    expect(missing("Is there an iron?", { amenities: ["iron"] })).toEqual([]);
  });

  it("is what the guide does not say of it", () => {
    const parking = guide(section("parking", "Garage under the house, space 4."));
    expect(missing("Where can we park?", { guide: parking })).toEqual([]);
    expect(missing("How much is the parking?", { guide: parking })).toEqual([
      "guide:parking::price",
    ]);
  });

  it("is a yes or a no, and then what one costs", () => {
    expect(missing("Can we bring our dog?")).toEqual(["house:pets"]);
    expect(missing("Can we bring our dog?", { house: { pets: "yes" } })).toEqual([]);
    expect(
      missing("Can we bring our dog, and how much is it?", { house: { pets: "yes" } }),
    ).toEqual(["guide:house_rules:pets:price"]);
  });

  it("is one line, however often it is asked in a message", () => {
    expect(missing("Is there an iron? I need the iron tonight. Is there an iron?")).toEqual([
      "guide:amenities:iron:",
    ]);
  });

  it("is nothing where a person has to decide", () => {
    expect(missing("Could we get a discount?")).toEqual([]);
  });
});
