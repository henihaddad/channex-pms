import { describe, expect, it } from "vitest";
import { triage, type AnswerPhrase } from "@pms/core";
import { REPLY_LANGUAGES, replyGlue, replyLanguage, sayToGuest } from "./reply-phrases.js";

const FULL = {
  time: "13:00",
  date: "2027-01-07",
  priceMinor: 8500,
  n: 4,
  channel: "Airbnb",
  address: "Rua dos Remédios 41, 1100-442 Lisbon",
};
const ALL: AnswerPhrase[] = [
  "early_yes",
  "early_from",
  "early_no",
  "arrival_ok",
  "late_yes",
  "late_no_arrival",
  "late_no",
  "night_yes_direct",
  "night_yes_channel",
  "night_no",
  "guest_yes",
  "guest_no",
  "dates_channel",
  "dates_direct",
  "cancel_channel",
  "pets_yes",
  "pets_no",
  "breakfast_yes",
  "breakfast_no",
  "children_yes",
  "children_no",
  "luggage_yes",
  "luggage_no",
  "invoice_details",
  "lost_look",
  "problem_now",
  "problem_seen",
  "hours_in",
  "hours_out",
  "address_is",
  "will_answer",
];

describe("what guests read", () => {
  it("every sentence exists in every language with every value filled in", () => {
    for (const language of REPLY_LANGUAGES)
      for (const phrase of ALL) {
        const text = sayToGuest(phrase, FULL, { language, currency: "EUR" });
        expect(text.length, `${language} ${phrase}`).toBeGreaterThan(8);
        expect(text, `${language} ${phrase}`).not.toMatch(/[{}]|undefined/);
      }
  });

  it("the same facts appear in every translation of a sentence", () => {
    const values = (phrase: AnswerPhrase, language: (typeof REPLY_LANGUAGES)[number]) => {
      const t = sayToGuest(phrase, FULL, { language, currency: "EUR" });
      return ["13:00", "7", "85", "4", "Airbnb", "Remédios"].filter((v) => t.includes(v));
    };
    for (const phrase of ALL)
      for (const language of REPLY_LANGUAGES)
        expect(values(phrase, language), `${language} ${phrase}`).toEqual(values(phrase, "en"));
  });

  it("writes dates, amounts and names the guest's way", () => {
    expect(sayToGuest("night_yes_direct", FULL, { language: "en", currency: "EUR" })).toBe(
      "Yes, the night of 7 January is free and costs €85, taxes and fees included. Shall I add it to your booking?",
    );
    expect(sayToGuest("night_yes_direct", FULL, { language: "fr", currency: "EUR" })).toMatch(
      /^Oui, la nuit du 7 janvier est libre et coûte 85\s€, taxes et frais compris\./,
    );
    expect(
      sayToGuest("night_yes_direct", { date: "2027-01-07" }, { language: "de", currency: "EUR" }),
    ).toBe("Ja, die Nacht vom 7. Januar ist frei. Den Preis schicke ich Ihnen gleich.");
    // three decimals in Tunisia, none in Japan: the amount is in minor units everywhere
    expect(
      sayToGuest(
        "night_yes_direct",
        { date: "2027-01-07", priceMinor: 120500 },
        { language: "ar", currency: "TND" },
      ),
    ).toMatch(/120.500/);
    expect(replyGlue("es", "Ana").greeting).toBe("Hola, Ana:");
    expect(replyLanguage(null, "pt-BR", "fr")).toBe("pt");
    expect(replyLanguage("pl", null)).toBe("en");
  });

  it("is written in the language it claims", () => {
    for (const language of REPLY_LANGUAGES) {
      const letter = ALL.map((p) => sayToGuest(p, FULL, { language, currency: "EUR" }));
      expect(triage(letter).language, language).toBe(language);
    }
  });
});
