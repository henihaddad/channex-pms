import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import {
  BRIEF_HOURS,
  BRIEF_HOURS_LATE,
  briefDue,
  briefIsEmpty,
  isTimeZone,
  NEW_BRIEF,
  nextBrief,
  PUT_RIGHT_BY,
  type Brief,
  type BriefSetting,
} from "./index.js";

const seven: BriefSetting = { ...NEW_BRIEF, enabled: true, timezone: "Europe/Lisbon" };

describe("whose morning it is (DAY-2)", () => {
  it("waits for the hour on the reader's own clock", () => {
    // Lisbon is an hour ahead of UTC in October
    expect(briefDue(seven, null, "2026-10-01T05:59:59Z")).toBeNull();
    expect(briefDue(seven, null, "2026-10-01T06:00:00Z")).toBe("2026-10-01");
    expect(briefDue({ ...seven, timezone: "America/New_York" }, null, "2026-10-01T06:00:00Z")).toBe(
      null,
    );
    // Kiritimati is a day ahead
    expect(
      briefDue({ ...seven, timezone: "Pacific/Kiritimati" }, null, "2026-10-01T17:30:00Z"),
    ).toBe("2026-10-02");
  });

  it("is made once a day, and not at all when the morning is over", () => {
    expect(briefDue(seven, "2026-10-01", "2026-10-01T06:30:00Z")).toBeNull();
    expect(briefDue(seven, "2026-09-30", "2026-10-01T06:30:00Z")).toBe("2026-10-01");
    // the worker was down until ten: still of use; until eleven: no more
    expect(briefDue(seven, null, "2026-10-01T09:59:00Z")).toBe("2026-10-01");
    expect(briefDue(seven, null, "2026-10-01T10:00:00Z")).toBeNull();
  });

  it("comes on the days somebody works, and to nobody who did not ask", () => {
    const weekdays = [1, 2, 3, 4, 5];
    // 3 October 2026 is a Saturday
    expect(briefDue({ ...seven, weekdays }, null, "2026-10-03T07:00:00Z")).toBeNull();
    expect(briefDue({ ...seven, weekdays }, null, "2026-10-05T07:00:00Z")).toBe("2026-10-05");
    expect(briefDue({ ...NEW_BRIEF, timezone: "UTC" }, null, "2026-10-05T08:00:00Z")).toBeNull();
  });

  it("asks a clock every quarter of an hour and makes exactly one for each chosen day", () => {
    const zones = ["Europe/Lisbon", "Asia/Kathmandu", "America/St_Johns", "Australia/Lord_Howe"];
    fc.assert(
      fc.property(
        fc.constantFrom(...zones),
        fc.constantFrom(...BRIEF_HOURS),
        fc.uniqueArray(fc.integer({ min: 1, max: 7 })),
        // any day of two years, so that both changes of the clock are in it
        fc.integer({ min: 0, max: 730 }),
        fc.integer({ min: 0, max: 14 }),
        (timezone, hour, weekdays, start, minute) => {
          const setting = { enabled: true, hour, weekdays, timezone };
          let at = Temporal.Instant.from("2026-01-01T00:00:00Z").add({
            hours: 24 * start,
            minutes: minute,
          });
          const made: string[] = [];
          for (let i = 0; i < 4 * 24 * 9; i++) {
            const day = briefDue(setting, made.at(-1) ?? null, at.toString());
            if (day !== null) {
              const here = at.toZonedDateTimeISO(timezone);
              expect(here.toPlainDate().toString()).toBe(day);
              expect(weekdays).toContain(here.dayOfWeek);
              // within a quarter of an hour of the time they asked for, but for the first day,
              // when the clock may have started in the middle of a morning
              if (made.length > 0 || i > 4 * BRIEF_HOURS_LATE) {
                expect(here.hour).toBe(hour);
                expect(here.minute).toBeLessThan(15);
              }
              made.push(day);
            }
            at = at.add({ minutes: 15 });
          }
          expect(new Set(made).size).toBe(made.length);
          // nine days have every weekday in them at least once
          expect(new Set(made.map((d) => Temporal.PlainDate.from(d).dayOfWeek)).size).toBe(
            weekdays.length,
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("the next one", () => {
  it("is today until the morning is over, then the next day that was chosen", () => {
    expect(nextBrief(seven, null, "2026-10-01T03:00:00Z")).toBe("2026-10-01");
    expect(nextBrief(seven, "2026-10-01", "2026-10-01T07:00:00Z")).toBe("2026-10-02");
    expect(nextBrief(seven, null, "2026-10-01T10:00:00Z")).toBe("2026-10-02");
    // only Thursdays, and this one is over
    expect(nextBrief({ ...seven, weekdays: [4] }, null, "2026-10-01T10:00:00Z")).toBe("2026-10-08");
    expect(nextBrief({ ...seven, weekdays: [] }, null, "2026-10-01T03:00:00Z")).toBeNull();
    expect(nextBrief({ ...seven, enabled: false }, null, "2026-10-01T03:00:00Z")).toBeNull();
  });

  it("is the day the clock will find", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("Europe/Lisbon", "Asia/Kathmandu", "America/St_Johns", "Pacific/Apia"),
        fc.constantFrom(...BRIEF_HOURS),
        fc.uniqueArray(fc.integer({ min: 1, max: 7 }), { minLength: 1 }),
        fc.integer({ min: 0, max: 17_520 }),
        (timezone, hour, weekdays, hours) => {
          const setting = { enabled: true, hour, weekdays, timezone };
          let at = Temporal.Instant.from("2026-01-01T00:07:00Z").add({ hours });
          const said = nextBrief(setting, null, at.toString());
          let day: string | null = null;
          for (let i = 0; day === null && i < 4 * 24 * 9; i++) {
            day = briefDue(setting, null, at.toString());
            at = at.add({ minutes: 15 });
          }
          expect(day).toBe(said);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("a quiet day (DAY-3)", () => {
  const quiet: Brief = {
    day: "2026-10-01",
    since: "2026-09-30",
    needs: [],
    arrivals: [],
    departures: [],
    cleans: [],
    booked: [],
    done: { answers: 3, messages: 2, nights: 40, paid: [] },
  };

  it("is no reason for a mail, whatever the product did by itself", () => {
    expect(briefIsEmpty(quiet)).toBe(true);
    expect(briefIsEmpty({ ...quiet, needs: [{ kind: "waiting", n: 1, path: "/inbox" }] })).toBe(
      false,
    );
  });
});

describe("the clock of a place", () => {
  it("is known by its name", () => {
    expect(isTimeZone("Europe/Lisbon")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Europe/Nowhere")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});

describe("who is asked to put a thing right (DAY-4)", () => {
  it("names a right that changes something, for every kind of thing that waits", () => {
    for (const rights of Object.values(PUT_RIGHT_BY)) {
      expect(rights.length).toBeGreaterThan(0);
      expect(rights.filter((right) => right.endsWith(":read"))).toEqual([]);
    }
  });
});
