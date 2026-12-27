import { describe, expect, it } from "vitest";
import { CALENDAR_SITES } from "@pms/core";
import { createTranslator } from "next-intl";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import {
  agoText,
  doesText,
  fetchedStanding,
  guideFor,
  guideName,
  GUIDES,
  guideSteps,
  leftOutLines,
  problemText,
  type AnyProblem,
  type SayLinks,
} from "./calendar-link-text";

const LOCALES = ["en", "fr", "ar"] as const;
const say = (locale: (typeof LOCALES)[number]): SayLinks =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "calendarLinks",
    onError: (e) => {
      throw e;
    },
  }) as unknown as SayLinks;

const PROBLEMS: AnyProblem[] = [
  "empty",
  "not_address",
  "private",
  "credentials",
  "guest_page",
  "own_address",
  "already_linked",
  "not_found",
  "refused",
  "busy",
  "unreachable",
  "timeout",
  "too_big",
  "not_calendar",
  "cut_off",
  "private_address",
];
const nights = (n: Partial<Parameters<typeof doesText>[0]>) => ({
  kind: "stay" as const,
  outcome: "adds" as const,
  settled: false,
  stay: null,
  ...n,
});

describe("calendar links in words", () => {
  it("says what is wrong with an address in every language, with or without a site's name", () => {
    for (const locale of LOCALES)
      for (const p of PROBLEMS)
        for (const site of ["Vrbo", null]) {
          const text = problemText(p, site, say(locale));
          expect(text.length, `${locale} ${p}`).toBeGreaterThan(10);
          expect(text).not.toContain("{");
        }
    expect(problemText("not_found", "Vrbo", say("en"))).toMatch(/^Vrbo has no calendar/);
    expect(problemText("unreachable", null, say("en"))).toMatch(/^The other site/);
  });

  it("says what each entry does here, and whose stay it is", () => {
    const t = say("en");
    expect(doesText(nights({}), t)).toBe("Closed for this stay");
    expect(doesText(nights({ kind: "closed" }), t)).toBe("Closed here too");
    expect(doesText(nights({ kind: "taken" }), t)).toBe("Closed here too");
    expect(doesText(nights({ outcome: "left" }), t)).toBe("Stays open here");
    expect(doesText(nights({ outcome: "same" }), t)).toBe("Was closed here already");
    expect(doesText(nights({ outcome: "same", stay: { guest: "Ana Reis" } }), t)).toBe(
      "The same stay as Ana Reis’s",
    );
    expect(doesText(nights({ outcome: "clash", stay: { guest: "Ana Reis" } }), t)).toBe(
      "Ana Reis has these nights here",
    );
    // a booking without a name, and one that is gone since
    expect(doesText(nights({ outcome: "clash", stay: { guest: "" } }), t)).toBe(
      "a guest has these nights here",
    );
    expect(doesText(nights({ outcome: "clash" }), t)).toBe("a guest has these nights here");
  });

  it("counts from when a site last read us, and knows when it has stopped", () => {
    const now = new Date("2026-10-01T12:00:00Z");
    expect(agoText("2026-10-01T11:59:30Z", now, "en", say("en"))).toBe("just now");
    expect(agoText("2026-10-01T11:56:00Z", now, "en", say("en"))).toMatch(/^4 ?min.* ago$/);
    expect(fetchedStanding(null, now)).toBe("never");
    expect(fetchedStanding("2026-10-01T02:00:00Z", now)).toBe("fine");
    expect(fetchedStanding("2026-09-29T02:00:00Z", now)).toBe("late");
  });

  it("has the steps for every site in every language, and general ones for the rest", () => {
    for (const site of CALENDAR_SITES) expect(GUIDES).toContain(guideFor(site));
    expect(guideFor("vrbo")).toBe("vrbo");
    expect(guideFor("holidu")).toBe("other");
    for (const g of GUIDES)
      for (const what of ["get", "give"] as const) {
        const steps = LOCALES.map((l) => guideSteps(what, g, say(l)).length);
        expect(steps[0], `${what} ${g}`).toBeGreaterThan(1);
        expect(new Set(steps).size, `${what} ${g} has as many steps in every language`).toBe(1);
      }
    expect(guideName("google", say("en"))).toBe("Google Calendar");
    expect(guideName("other", say("en"))).toBe("Another site");
  });

  it("names what was in the calendar and is not read, and nothing else", () => {
    const none = { ours: 0, repeating: 0, withoutNight: 0, unreadable: 0, tooMany: 0 };
    expect(leftOutLines(null, say("en"))).toEqual([]);
    expect(leftOutLines(none, say("en"))).toEqual([]);
    expect(leftOutLines({ ...none, ours: 2, unreadable: 1 }, say("en"))).toEqual([
      "2 entries: your own stays coming back",
      "1 entry whose dates make no sense",
    ]);
  });
});
