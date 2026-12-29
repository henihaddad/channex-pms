import { describe, expect, it } from "vitest";
import { asksSomething, doubts, triage, type Answered, type Ask, type Whose } from "./index.js";

const told = (kind: Ask["kind"], text: string, more: Partial<Answered> = {}): Answered => ({
  ask: { kind, quote: "" },
  text,
  ...more,
});
const PARKING = told("parking", "There is a garage 200 m away, Garagem do Carmo, 18 € a day.");
const words = (said: string, replies: Answered[], whose: Partial<Whose> = {}): string[] =>
  doubts([said], replies, { language: "en", ...whose }).flatMap((d) => d.words);

describe("what nobody understood in a message (spec 09 §9.2b)", () => {
  it("is a word that is neither known nor in the reply", () => {
    expect(words("Is there parking?", [PARKING])).toEqual([]);
    expect(words("Is there parking for a caravan?", [PARKING])).toEqual(["caravan"]);
    expect(
      words("Is there parking for a caravan?", [
        told("parking", "Caravans can stand behind the house."),
      ]),
    ).toEqual([]);
  });

  it("keeps the guest's sentence and their own spelling", () => {
    expect(
      doubts(["Hi! Is there parking? We also need a fishing licence."], [PARKING], {
        language: "en",
      }),
    ).toEqual([
      { quote: "We also need a fishing licence.", words: expect.arrayContaining(["licence"]) },
    ]);
  });

  it("is a thing that was asked for and is passed over in silence", () => {
    const iron = told("amenities", "The iron stands in the hall cupboard.");
    expect(words("Is there an iron?", [iron])).toEqual([]);
    expect(words("Is there an iron and a hairdryer?", [iron])).toEqual(["hairdryer"]);
  });

  it("is a no beside the question, and an hour nobody answered", () => {
    expect(words("Is there parking? Because the garage was closed.", [PARKING])).not.toEqual([]);
    expect(words("Is the Wi-Fi free until 23:45?", [told("wifi", "Network: Loft")])).toContain(
      "23",
    );
  });

  it("knows names, dates and how many they are", () => {
    const names = ["Marta Silva", "Casa Atlântico", "Lisboa"];
    expect(
      words("Hi, Marta here, we are 2 adults and arrive on 12 July. Is there parking?", [PARKING]),
    ).toEqual([]);
    expect(words("Is there parking at Casa Atlântico?", [PARKING], { names })).toEqual([]);
    // a place may be called after what a guest asks for
    expect(words("Is there a garden?", [PARKING], { names: ["The Garden House"] })).toContain(
      "garden",
    );
    expect(words("Hello Beatriz, is there parking?", [PARKING])).toEqual([]);
  });

  it("leaves alone what a person answers in any case, and what nobody asked", () => {
    expect(
      words("Is there parking? Could we check in at noon with our llama?", [PARKING], {
        waits: ["arrival_time"],
      }),
    ).toEqual([]);
    expect(words("Is there parking? Thank you so much, best wishes", [PARKING])).toEqual([]);
  });

  it("reads the language the guest writes in", () => {
    const fr = told("parking", "Le parking est au coin de la rue, 18 € par jour.");
    expect(words("Y a-t-il un parking ?", [fr], { language: "fr" })).toEqual([]);
    expect(words("Y a-t-il un parking pour une péniche ?", [fr], { language: "fr" })).toEqual([
      "péniche",
    ]);
  });

  it("knows the room of a guest house when somebody asks by when to leave it", () => {
    const out = (said: string, language: string) =>
      words(said, [told("hours_out", "11:00")], { language });
    expect(out("À quelle heure faut-il libérer la chambre demain ?", "fr")).toEqual([]);
    expect(out("Bis wann müssen wir morgen aus dem Zimmer sein?", "de")).toEqual([]);
    expect(out("By what time do we need to vacate the room?", "en")).toEqual([]);
  });
});

describe("an answer to our own question", () => {
  it("is no courtesy", () => {
    expect(triage(["Yes, thank you!"]).answerNeeded).toBe(false);
    expect(triage(["Yes, thank you!"], { asked: true }).answerNeeded).toBe(true);
    expect(triage(["Oui, merci"], { before: "fr", asked: true }).answerNeeded).toBe(true);
    // a thank-you stays one
    expect(triage(["Thank you!"], { asked: true }).answerNeeded).toBe(false);
  });

  it("is only there when we asked something", () => {
    expect(asksSomething("The night is free and costs €85. Shall I add it to your booking?")).toBe(
      true,
    );
    expect(asksSomething("The code is 4821. See you on Monday!")).toBe(false);
    expect(asksSomething("Welcome! Is everything all right?")).toBe(false);
    expect(asksSomething("هل تريدون أن نضيف الليلة؟")).toBe(true);
    expect(asksSomething("")).toBe(false);
  });
});
