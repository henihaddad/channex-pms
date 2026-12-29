import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { WHYS, type Reason } from "@pms/core";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import { autoLine, whyWords } from "./auto-answers";

type Say = Parameters<typeof whyWords>[0];
const LOCALES = ["en", "fr", "ar"] as const;
const say = (locale: (typeof LOCALES)[number]): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale],
    namespace: "replies",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;

const goes = {
  state: "goes",
  at: "2026-10-12T14:05:00.000Z",
  writing: false,
  time: "14:05",
  day: null,
  soon: false,
} as const;
const line = (
  now: Parameters<typeof autoLine>[1],
  at: Partial<Parameters<typeof autoLine>[2]> = {},
) => autoLine(say("en"), now, { here: true, writing: false, ...at }, "en");

describe("the words of automatic answers (spec 09 §9.2b)", () => {
  it("has a sentence for every reason, with what it is about and without", () => {
    for (const locale of LOCALES)
      for (const why of WHYS) {
        const full: Reason = { why, asks: ["parking"], things: ["iron"], wants: ["price"] };
        for (const r of [full, { why }]) {
          const words = whyWords(say(locale), r, locale, [{ quote: "…", words: ["caravan"] }]);
          expect(words, `${locale} ${why}`).toMatch(/\S.*[.。]$/u);
          expect(words, `${locale} ${why}`).not.toMatch(/undefined|[{}]/u);
        }
      }
  });

  it("names what nobody has written down, or what was asked", () => {
    const t = say("en");
    expect(whyWords(t, { why: "not_written", asks: ["amenities"], things: ["iron"] }, "en")).toBe(
      "It is written nowhere: iron.",
    );
    expect(whyWords(t, { why: "not_written", asks: ["parking"] }, "en")).toBe(
      "It is written nowhere: Parking.",
    );
    expect(
      whyWords(t, { why: "unsure" }, "en", [{ quote: "For a caravan?", words: ["caravan"] }]),
    ).toBe("Not sure what this means: “caravan”.");
    expect(whyWords(t, { why: "unsure" }, "en", [{ quote: "Hm?", words: [] }])).toBe(
      "Not sure what this means: “Hm?”.",
    );
  });

  it("says when it goes, and whether the box holds it", () => {
    expect(line(goes)).toEqual({
      text: "Goes out by itself at 14:05, as it stands here.",
      press: "stop",
    });
    expect(line({ ...goes, day: "2026-10-13" }).text).toMatch(
      /^Goes out by itself on .*13.* at 14:05, as it stands here\.$/u,
    );
    expect(line({ ...goes, soon: true }).text).toBe(
      "Goes out by itself any moment, as it stands here.",
    );
    expect(line(goes, { here: false }).text).toBe(
      "An answer from your guide goes out by itself at 14:05.",
    );
    expect(line(goes, { writing: true })).toEqual({
      text: "The automatic answer waits while somebody is writing.",
      press: "stop",
    });
  });

  it("offers to let it go again, and automatic answers where people answer", () => {
    expect(line({ state: "stopped", by: "Vera" })).toEqual({
      text: "Vera held the automatic answer back.",
      press: "resume",
    });
    expect(line({ state: "stopped", by: null }).text).toBe("The automatic answer was held back.");
    expect(line({ state: "left", reasons: [{ why: "by_hand" }], unsure: [] })).toEqual({
      text: "Left to you. People answer in this conversation.",
      press: "by_itself",
    });
    // the heaviest reason is enough
    const two: Reason[] = [{ why: "upset" }, { why: "not_written", things: ["iron"] }];
    expect(line({ state: "left", reasons: two, unsure: [] })).toEqual({
      text: "Left to you. The guest is not happy.",
      press: null,
    });
  });
});
