import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import { cancellingWords, type Say } from "./terms";

const LOCALES = ["en", "fr", "ar"] as const;
const say = (locale: (typeof LOCALES)[number]): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "reservations.terms",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;

const STEPS = [
  { from: "2026-11-01", until: "2026-11-11", amountMinor: 0 },
  { from: "2026-11-12", until: "2026-11-13", amountMinor: 7_650 },
  { from: "2026-11-14", until: null, amountMinor: 15_300 },
];
const words = (steps: typeof STEPS, today: string, locale: (typeof LOCALES)[number] = "en") =>
  cancellingWords(steps, today, {
    say: say(locale),
    cash: (minor) => `€${(minor / 100).toFixed(2)}`,
    on: (iso) => iso.slice(5),
  });

describe("what cancelling at the channel costs the guest", () => {
  it("says every step that is still to come", () => {
    expect(words(STEPS, "2026-11-05")).toBe(
      "What cancelling costs the guest there: nothing until 11-11, then €76.50 until 11-13, then €153.00.",
    );
  });

  it("leaves out the steps that are over", () => {
    expect(words(STEPS, "2026-11-12")).toContain("there: €76.50 until 11-13, then €153.00.");
    expect(words(STEPS, "2026-11-20")).toContain("there: €153.00.");
  });

  it("costs nothing before the first step the channel names", () => {
    const late = STEPS.slice(1);
    expect(words(late, "2026-11-05")).toContain("there: nothing until 11-11, then €76.50");
    expect(words(STEPS, "2026-10-01")).toContain("there: nothing until 11-11, then €76.50");
  });

  it("says nothing when the channel did not", () => {
    expect(words([], "2026-11-05")).toBeNull();
  });

  it("names every amount and date in every language", () => {
    for (const locale of LOCALES)
      for (const part of ["11-11", "€76.50", "11-13", "€153.00"])
        expect(words(STEPS, "2026-11-05", locale)).toContain(part);
  });
});
