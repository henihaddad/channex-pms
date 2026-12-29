import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isWithin, localTime, localToInstant } from "../shared/zone-time.js";
import type { Ask, AskKind } from "../triage/types.js";
import {
  ANSWER_WITHIN_MS,
  askedAgain,
  goesOutAt,
  inOrder,
  isTopic,
  keptForPeople,
  mayAnswerAlone,
  TOPIC_KEYS,
  whyNotAlone,
  WHYS,
  type Reason,
} from "./alone.js";
import type { AnswerCard, AnswerFact } from "./answers.js";

const quiet = { mood: "neutral", urgency: "normal", files: false } as const;
const ask = (kind: AskKind, more: Partial<Ask> = {}): Ask => ({ kind, quote: "…", ...more });
/** Settled by what the host has written down. */
const said = (kind: AskKind): AnswerCard => ({
  ask: ask(kind),
  state: "ready",
  fact: "in_guide",
  params: {},
  options: [{ key: "guide", recommended: true, text: "…" }],
  automatic: true,
});
const open = (
  kind: AskKind,
  fact: AnswerFact,
  params: AnswerCard["params"] = {},
  more: Partial<Ask> = {},
): AnswerCard => ({
  ask: ask(kind, more),
  state: "look",
  fact,
  params,
  options: [{ key: "reply", recommended: false, phrase: "will_answer" }],
  automatic: false,
});
const whys = (reasons: readonly Reason[]) => reasons.map((r) => r.why);

describe("whether an answer may leave without a person (spec 09 §9.2b)", () => {
  it("may when everything asked is settled, and nothing speaks against it", () => {
    expect(whyNotAlone([said("parking")], quiet)).toEqual([]);
    expect(whyNotAlone([said("parking"), said("wifi"), said("address")], quiet)).toEqual([]);
    expect(mayAnswerAlone([said("parking")], quiet)).toBe(true);
  });

  it("names what is missing, by the thing that was asked about", () => {
    expect(
      whyNotAlone(
        [
          said("wifi"),
          open("amenities", "not_in_guide", { things: ["iron"] }),
          open("parking", "guide_partly", { wants: ["price"] }),
        ],
        quiet,
      ),
    ).toEqual([
      { why: "not_written", asks: ["amenities", "parking"], things: ["iron"], wants: ["price"] },
    ]);
    // the same twice is said once
    expect(
      whyNotAlone(
        [
          open("amenities", "not_in_guide", { things: ["iron"] }),
          open("heating", "guide_partly", { things: ["iron", "fan"] }),
        ],
        quiet,
      ),
    ).toEqual([{ why: "not_written", asks: ["amenities", "heating"], things: ["iron", "fan"] }]);
  });

  it("puts the heaviest reason first", () => {
    const all = whyNotAlone(
      [
        open("local_tips", "not_in_guide"),
        open("late_checkout", "nobody_arrives"),
        open("problem", "problem", {}, { problem: "hot_water" }),
        open("invoice", "needs_details"),
      ],
      { mood: "upset", urgency: "today", files: true },
      { foreign: true },
    );
    expect(whys(all)).toEqual([
      "problem",
      "upset",
      "file",
      "decision",
      "yours",
      "not_written",
      "many",
      "other_language",
    ]);
    expect(whys(inOrder([...all].reverse()))).toEqual(whys(all));
  });

  it("leaves to a person what nobody understood, and what sounds urgent for no reason we know", () => {
    expect(whys(whyNotAlone([], quiet))).toEqual(["unsure"]);
    expect(whys(whyNotAlone([said("wifi")], quiet, { unsure: true }))).toEqual(["unsure"]);
    // whoever is upset says so in words of their own: that is reason enough
    expect(
      whys(whyNotAlone([said("wifi")], { ...quiet, mood: "upset" }, { unsure: true })),
    ).toEqual(["upset"]);
    expect(whys(whyNotAlone([said("wifi")], quiet, { unwritten: true }))).toEqual(["language"]);
    expect(whys(whyNotAlone([said("wifi")], { ...quiet, urgency: "today" }))).toEqual(["problem"]);
    // a card nobody has chosen an answer for is not settled, whatever it says of itself
    const undecided = { ...said("wifi"), options: [] };
    expect(mayAnswerAlone([undecided], quiet)).toBe(false);
  });

  it("knows a stay that is off, one that is over and a door without a code", () => {
    const why = (fact: AnswerFact) => whys(whyNotAlone([open("arrival", fact)], quiet));
    expect(why("stay_cancelled")).toEqual(["stay_off"]);
    expect(why("stay_no_show")).toEqual(["stay_off"]);
    expect(why("stay_over")).toEqual(["stay_over"]);
    expect(why("code_not_set")).toEqual(["no_code"]);
    expect(why("way_in_early")).toEqual(["not_yet"]);
  });
});

describe("the questions a host keeps for themselves", () => {
  it("are chosen by what they are about", () => {
    expect(keptForPeople(["wifi", "late_checkout", "parking"], ["hours"])).toEqual([
      "late_checkout",
    ]);
    expect(keptForPeople(["wifi", "amenities", "breakfast"], ["place", "wifi"])).toEqual([
      "wifi",
      "amenities",
      "breakfast",
    ]);
    expect(keptForPeople(["wifi"], [])).toEqual([]);
    expect(TOPIC_KEYS.every(isTopic)).toBe(true);
    expect(isTopic("toString")).toBe(false);
  });
});

describe("the same question after an automatic answer", () => {
  const HOUR = 60 * 60_000;
  const now = 100 * HOUR;
  const iron = ask("amenities", { things: ["iron"] });

  it("means that it did not help, for two days", () => {
    const given = [{ atMs: now - 5 * HOUR, asks: [iron] }];
    expect(askedAgain([iron], given, now)).toEqual(["amenities"]);
    expect(askedAgain([iron], given, now + 44 * HOUR)).toEqual([]);
  });

  it("is another question when it is about another thing", () => {
    const given = [{ atMs: now - HOUR, asks: [iron] }];
    expect(askedAgain([ask("amenities", { things: ["hairdryer"] })], given, now)).toEqual([]);
    expect(askedAgain([ask("amenities", { things: ["hairdryer", "iron"] })], given, now)).toEqual([
      "amenities",
    ]);
    // "what is there in the kitchen?" after the iron: nobody can say that it is new
    expect(askedAgain([ask("amenities")], given, now)).toEqual(["amenities"]);
    expect(askedAgain([ask("parking")], given, now)).toEqual([]);
  });
});

describe("when an answer goes out", () => {
  const zone = "Europe/Lisbon";
  const at = (time: string, date = "2026-07-13") => localToInstant(date, time, zone);
  const day = { from: "08:00", to: "22:00" };

  it("waits the minutes the host chose, and for the hours it may leave in", () => {
    expect(goesOutAt(at("10:00"), { minutes: 5, hours: null }, zone)).toBe(at("10:05"));
    expect(goesOutAt(at("10:00"), { minutes: 5, hours: day }, zone)).toBe(at("10:05"));
    // written at half past eleven at night: at eight in the morning
    expect(goesOutAt(at("23:30"), { minutes: 5, hours: day }, zone)).toBe(
      at("08:00", "2026-07-14"),
    );
    // only at night, while the office is closed
    const night = { from: "20:00", to: "08:00" };
    expect(goesOutAt(at("23:30"), { minutes: 5, hours: night }, zone)).toBe(at("23:35"));
    expect(goesOutAt(at("15:00"), { minutes: 5, hours: night }, zone)).toBe(at("20:00"));
    // written at nine in the morning, that would be eleven hours later; at half past seven, twelve
    expect(goesOutAt(at("09:00"), { minutes: 5, hours: night }, zone)).toBe(at("20:00"));
    expect(
      goesOutAt(at("08:00"), { minutes: 5, hours: { from: "21:00", to: "08:00" } }, zone),
    ).toBe(null);
  });

  it("is never before its time, never outside the hours and never half a day late", () => {
    const hour = fc
      .tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom("00", "30"))
      .map(([h, m]) => `${String(h).padStart(2, "0")}:${m}`);
    fc.assert(
      fc.property(
        fc.integer({ min: at("00:00", "2026-01-01"), max: at("00:00", "2027-12-31") }),
        fc.integer({ min: 1, max: 120 }),
        hour,
        hour,
        fc.constantFrom("Europe/Lisbon", "Africa/Tunis", "America/New_York", "Asia/Kolkata"),
        (wrote, minutes, from, to, tz) => {
          const out = goesOutAt(wrote, { minutes, hours: { from, to } }, tz);
          if (out === null) return;
          expect(out).toBeGreaterThanOrEqual(wrote + minutes * 60_000);
          if (from !== to)
            expect(isWithin(out, { from, to }, tz), localTime(out, tz).time).toBe(true);
          if (out > wrote + minutes * 60_000)
            expect(out - wrote).toBeLessThanOrEqual(ANSWER_WITHIN_MS);
        },
      ),
    );
  });
});

it("every reason is in the order once", () => {
  expect(new Set(WHYS).size).toBe(WHYS.length);
});
