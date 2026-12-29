import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import type { GuestOwing } from "@pms/jobs";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import ar from "@/messages/ar.json";
import { nextWords, ourTurn, type ToCome } from "./turn-words";

const LANGUAGES = { en, fr, ar } as const;
type Locale = keyof typeof LANGUAGES;
const sayIn = (locale: Locale) => {
  const t = createTranslator({ locale, messages: LANGUAGES[locale], namespace: "whoseTurn" });
  return (key: string, values?: Record<string, string | number>) =>
    t(key as Parameters<typeof t>[0], values);
};
const TODAY = "2027-03-10";
type Over = Partial<Omit<ToCome, "next">> & { next?: Partial<ToCome["next"]> };
const open = (over: Over): ToCome => ({
  attempts: 0,
  asks: 0,
  ours: null,
  quiet: null,
  ...over,
  next: { chargeOn: null, tellOn: null, askOn: null, yours: false, ...over.next },
});
const said = (over: Over, locale: Locale = "en") =>
  nextWords(sayIn(locale), open(over), {
    name: "Ana",
    card: "Visa ending in 4242",
    today: TODAY,
    locale,
  });

describe("what happens next with an amount", () => {
  it("names the card or the email and its day", () => {
    expect(said({ next: { chargeOn: "2027-03-20" } })).toEqual({
      ours: false,
      text: "Visa ending in 4242 is charged on Sat 20 Mar",
    });
    expect(said({ next: { askOn: TODAY } }).text).toBe("Ana gets an email today");
  });

  it("says what comes first, and last that the guest hears about it", () => {
    expect(said({ next: { chargeOn: "2027-03-20", tellOn: "2027-03-17" } }).text).toBe(
      "Visa ending in 4242 is charged on Sat 20 Mar · Ana hears about it on Wed 17 Mar",
    );
    expect(
      said({ attempts: 2, asks: 1, next: { chargeOn: "2027-03-13", askOn: "2027-03-12" } }).text,
    ).toBe("Ana is asked again on Fri 12 Mar · Visa ending in 4242 is tried again on Sat 13 Mar");
  });

  it("starts with our own turn, and its reason", () => {
    expect(said({ asks: 3, ours: "asked", next: { yours: true } })).toEqual({
      ours: true,
      text: "Your turn: asked 3 times, and nothing came",
    });
    // the card is still tried, but nobody can write to this guest
    expect(
      said({ attempts: 1, ours: "no_address", next: { chargeOn: TODAY, yours: true } }).text,
    ).toBe("Your turn: there is no email address · Visa ending in 4242 is tried again today");
  });

  it("says that nobody will be asked while there is still time", () => {
    expect(said({ quiet: "off" })).toEqual({
      ours: false,
      text: "nobody is asked automatically: emails about payments are switched off",
    });
  });

  it.each(["en", "fr", "ar"] as const)("has every reason and every step in %s", (locale) => {
    const reasons: Array<NonNullable<GuestOwing["why"]>> = [
      "asked",
      "channel",
      "no_way",
      "no_address",
      "off",
      "not_asked",
      "long_ago",
      "door",
      "left",
      "cancelled",
    ];
    for (const why of reasons) {
      const text = ourTurn(sayIn(locale), why, 3);
      expect(text).not.toContain("whoseTurn");
      expect(text).not.toMatch(/[{}]/);
    }
    for (const date of [TODAY, "2027-03-20"])
      for (const count of [0, 1])
        for (const step of ["chargeOn", "askOn", "tellOn"] as const) {
          const { text } = said({ attempts: count, asks: count, next: { [step]: date } }, locale);
          expect(text).not.toContain("whoseTurn");
          expect(text).toContain(step === "chargeOn" ? "4242" : "Ana");
        }
  });
});
