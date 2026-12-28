import { describe, expect, it } from "vitest";
import { NO_BOOKING_RULES, type BookingRules } from "@pms/core";
import { ruleList, sameRules, withParts } from "./words";

const rules = (r: Partial<BookingRules>): BookingRules => ({ ...NO_BOOKING_RULES, ...r });
const say = (key: string, values?: Record<string, string | number>): string =>
  [key, ...Object.values(values ?? {})].join(" ");
const list = (r: Partial<BookingRules>) => ruleList(rules(r), say);

describe("a place's rules in words", () => {
  it("no rules, no words", () => expect(list({})).toEqual([]));

  it("names each rule once, with its figures", () => {
    expect(list({ noticeUntil: 18 })).toEqual(["word.sameDay 18:00"]);
    expect(list({ noticeDays: 2 })).toEqual(["word.notice 2"]);
    expect(list({ noticeDays: 1, noticeUntil: 9, windowMonths: 12, gapNights: 1 })).toEqual([
      "word.noticeUntil 1 09:00",
      "word.window 12",
      "word.gap 1",
    ]);
    expect(list({ keepRooms: 2 })).toEqual(["word.keep 2"]);
    expect(list({ keepRooms: 2, releaseDays: 0 })).toEqual(["word.keepToday 2"]);
    expect(list({ keepRooms: 2, releaseDays: 7 })).toEqual(["word.keepUntil 2 7"]);
  });

  it("only the parts asked for", () => {
    const all = rules({ noticeDays: 1, windowMonths: 6, gapNights: 1, keepRooms: 1 });
    expect(ruleList(all, say, new Set(["window", "gap"]))).toEqual(["word.window 6", "word.gap 1"]);
  });
});

describe("the same rules at other places", () => {
  const from = rules({ noticeDays: 2, noticeUntil: 18, windowMonths: 6, gapNights: 1 });
  const own = rules({ noticeDays: 0, windowMonths: 12, keepRooms: 3, releaseDays: 5 });

  it("takes over the ticked parts and leaves the others", () => {
    expect(withParts(own, from, new Set(["notice", "gap"]))).toEqual(
      rules({
        noticeDays: 2,
        noticeUntil: 18,
        windowMonths: 12,
        gapNights: 1,
        keepRooms: 3,
        releaseDays: 5,
      }),
    );
    expect(withParts(own, from, new Set())).toEqual(own);
  });

  it("knows when there is nothing to change", () => {
    expect(sameRules(own, { ...own })).toBe(true);
    expect(sameRules(own, from)).toBe(false);
    // until when nothing is kept says nothing
    expect(sameRules(rules({ releaseDays: 3 }), rules({}))).toBe(true);
    expect(sameRules(rules({ keepRooms: 1, releaseDays: 3 }), rules({ keepRooms: 1 }))).toBe(false);
  });
});
