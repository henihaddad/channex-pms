import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { CALENDAR_SITES } from "@pms/core";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import type { LinkProblem, StayHere } from "@/server/calendar-links";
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
  sumsOf,
  withoutClosed,
  type SayLinks,
} from "./calendar-links";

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

const PROBLEMS: LinkProblem[] = [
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
type Nights = Parameters<typeof doesText>[0];
const nights = (n: Partial<Nights> = {}): Nights => ({
  kind: "stay",
  outcome: "adds",
  same: null,
  double: null,
  ...n,
});
const stay = (short: string | null): StayHere => ({
  bookingId: "b1",
  bookingRoomId: "r1",
  propertyId: "p1",
  guest: short === null ? null : { short, first: short.split(" ")[0]! },
  sameRoom: true,
});
const double = (
  d: Partial<NonNullable<Nights["double"]>> = {},
): Pick<Nights, "outcome" | "double"> => ({
  outcome: "clash",
  double: { kind: "stays", nights: ["2026-10-02"], ours: [stay("Ana S.")], others: [], ...d },
});

describe("linked calendars in words", () => {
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

  it("says what each range of nights does here", () => {
    const does = (n: Partial<Nights>, rooms = 1) => doesText(nights(n), rooms, say("en"), "en");
    expect(does({})).toBe("Closed for this stay");
    expect(does({ kind: "closed" })).toBe("Closed here too");
    expect(does({ kind: "taken" })).toBe("Closed here too");
    expect(does({}, 3)).toBe("One room less is for sale");
    expect(does({ outcome: "left" })).toBe("Changes nothing here");
    expect(does({ outcome: "same" })).toBe("Was closed here already");
    expect(does({ outcome: "same", same: stay("Ana S.") })).toBe("The same stay as Ana S.’s");
    // whoever looks may not know who the guests are
    expect(does({ outcome: "same", same: stay(null) })).toBe("The same as a stay here");
  });

  it("says who has the nights already, and that a guest comes to a room that is closed", () => {
    const does = (n: Partial<Nights>, rooms = 1) => doesText(nights(n), rooms, say("en"), "en");
    expect(does(double())).toBe("Taken here by Ana S.");
    expect(does(double({ ours: [stay("Ana S.")], others: ["Holidu"] }))).toBe(
      "Taken here by Ana S. and a guest from Holidu",
    );
    // two linked sites, and nobody of ours
    expect(does(double({ ours: [], others: ["Holidu"] }))).toBe(
      "Taken here by a guest from Holidu",
    );
    expect(does(double({ ours: [stay("Ana S."), stay("Rui P.")] }), 2)).toBe(
      "One guest too many, with Ana S. and Rui P.",
    );
    // two of them without a name are said once
    expect(does(double({ ours: [stay(null), stay(null)] }), 2)).toBe(
      "One guest too many, with a guest",
    );
    expect(does(double({ kind: "closed", ours: [] }))).toBe(
      "Closed here, but this guest is coming",
    );
    // in a combined listing the calendar only adds, and somebody in another part of it is in the way
    expect(does({ ...double(), outcome: "adds" })).toBe("Taken here by Ana S.");
  });

  it("speaks every language", () => {
    for (const locale of LOCALES)
      for (const rooms of [1, 4])
        for (const n of [
          nights(),
          nights({ kind: "closed" }),
          nights({ outcome: "same" }),
          nights({ outcome: "same", same: stay("Ana S.") }),
          nights({ outcome: "same", same: stay(null) }),
          nights({ outcome: "left" }),
          nights(double()),
          nights(double({ ours: [stay(null)], others: ["Holidu"] })),
          nights(double({ kind: "closed" })),
        ])
          expect(doesText(n, rooms, say(locale), locale)).not.toMatch(/[{}]|calendarLinks/);
  });

  it("counts what linking comes to, with what needs a hand first", () => {
    const all = [
      nights(),
      nights(),
      nights({ kind: "taken" }),
      nights({ kind: "closed" }),
      nights({ outcome: "same" }),
      nights(double()),
      nights(double({ kind: "closed", ours: [] })),
    ];
    expect(sumsOf(all, 2)).toEqual([
      { key: "shut", n: 1 },
      { key: "clash", n: 1 },
      { key: "stays", n: 2 },
      { key: "taken", n: 1 },
      { key: "closed", n: 1 },
      { key: "same", n: 1 },
      { key: "gone", n: 2 },
    ]);
    // nights without a guest stay open: the others are as they were
    expect(sumsOf(withoutClosed(all), 0).map((s) => s.key)).toEqual([
      "shut",
      "clash",
      "stays",
      "taken",
      "open",
      "same",
    ]);
    expect(sumsOf([], 0)).toEqual([]);
    for (const locale of LOCALES)
      for (const { key } of [...sumsOf(all, 1), { key: "open" }])
        for (const n of [1, 2, 3, 11, 100])
          for (const rooms of [1, 2])
            expect(say(locale)(`form.sums.${key}`, { n, rooms })).not.toMatch(/[{}]/);
    const stays = (n: number, rooms: number) => say("en")("form.sums.stays", { n, rooms });
    expect(stays(1, 1)).toBe("1 stay: its nights close here");
    expect(stays(2, 3)).toBe("2 stays: each takes one of your rooms");
  });

  it("counts from when a site last read us, and knows when it has stopped", () => {
    const now = new Date("2026-10-01T12:00:00Z");
    expect(agoText("2026-10-01T11:59:30Z", now, "en", say("en"))).toBe("just now");
    expect(agoText("2026-10-01T11:56:00Z", now, "en", say("en"))).toMatch(/^4 ?min.* ago$/);
    const [recently, days] = ["2026-10-01T02:00:00Z", "2026-09-29T02:00:00Z"];
    const at = (fetchedAt: string | null, sells: boolean) =>
      fetchedStanding({ fetchedAt, sells }, now);
    expect([null, recently, days].map((x) => at(x, true))).toEqual(["never", "fine", "late"]);
    // nobody books in a calendar of the host's own: there is nothing to finish
    expect([null, recently, days].map((x) => at(x, false))).toEqual(["optional", "fine", "fine"]);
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
