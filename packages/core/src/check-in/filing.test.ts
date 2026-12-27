import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import {
  checkInProgress,
  checkPeople,
  codeHeld,
  DEFAULT_CHECK_IN,
  filingState,
  filingWindow,
  keptUntil,
  parseCheckIn,
  rulesText,
  workingDayAfter,
  type CheckInSettings,
  type FilingFacts,
} from "./index.js";
import { complete, guest, stayIn } from "./people.fixtures.js";

const day = fc
  .integer({ min: 0, max: 3000 })
  .map((n) => LocalDate.parse("2024-01-01").plusDays(n).toString());

describe("when a stay has to be reported", () => {
  const stay = {
    // a Tuesday
    arrivalDate: "2026-12-29",
    departureDate: "2027-01-03",
    checkInTime: "15:00",
    timezone: "Europe/Lisbon",
  };

  it("is three working days in Portugal, the whole of the last one", () => {
    expect(filingWindow("siba", stay)).toEqual({
      from: "2026-12-29T15:00:00.000Z",
      // Wednesday, Thursday, Friday
      due: "2027-01-02T00:00:00.000Z",
    });
    // arriving on a Thursday: Friday, Monday, Tuesday
    expect(filingWindow("siba", { ...stay, arrivalDate: "2026-12-31" })!.due).toBe(
      "2027-01-06T00:00:00.000Z",
    );
    // summer time
    expect(filingWindow("siba", { ...stay, arrivalDate: "2026-07-06" })!.due).toBe(
      "2026-07-09T23:00:00.000Z",
    );
  });

  it("is a day in Spain and Italy, and six hours for one night in Italy", () => {
    const madrid = { ...stay, timezone: "Europe/Madrid" };
    expect(filingWindow("ses", madrid)).toEqual({
      from: "2026-12-29T14:00:00.000Z",
      due: "2026-12-30T14:00:00.000Z",
    });
    expect(filingWindow("alloggiati", madrid)!.due).toBe("2026-12-30T14:00:00.000Z");
    const night = { ...madrid, departureDate: "2026-12-30" };
    expect(filingWindow("alloggiati", night)!.due).toBe("2026-12-29T20:00:00.000Z");
    expect(filingWindow("ses", night)!.due).toBe("2026-12-30T14:00:00.000Z");
  });

  it("is never in France, where the form stays with the host", () => {
    expect(filingWindow("police_form", stay)).toBeNull();
  });

  it("counts from Monday to Friday only", () => {
    fc.assert(
      fc.property(day, fc.integer({ min: 1, max: 9 }), (start, n) => {
        const end = LocalDate.parse(workingDayAfter(start, n));
        expect(end.dayOfWeek).toBeLessThan(6);
        let days = 0;
        for (let d = LocalDate.parse(start).plusDays(1); !d.isAfter(end); d = d.plusDays(1))
          if (d.dayOfWeek < 6) days++;
        expect(days).toBe(n);
      }),
    );
  });
});

describe("how far a report is", () => {
  const facts: FilingFacts = {
    reported: 2,
    complete: true,
    filed: null,
    fingerprint: "a",
    window: { from: "2026-12-29T15:00:00.000Z", due: "2027-01-02T00:00:00.000Z" },
    now: "2026-12-30T10:00:00.000Z",
  };
  it.each([
    ["open", {}],
    ["later", { now: "2026-12-29T14:59:00.000Z" }],
    ["answers", { complete: false }],
    ["late", { now: "2027-01-02T00:00:00.000Z" }],
    // late whether or not the answers are there: somebody has to ask for them now
    ["late", { now: "2027-01-02T00:00:00.000Z", complete: false }],
    ["nobody", { reported: 0, now: "2027-01-05T00:00:00.000Z" }],
    ["answers", { reported: null, complete: false }],
    ["filed", { filed: { fingerprint: "a" }, now: "2027-01-05T00:00:00.000Z" }],
    ["changed", { filed: { fingerprint: "b" } }],
    ["form", { window: null }],
    ["answers", { window: null, complete: false }],
  ] as const)("is %s with %o", (state, over) => {
    expect(filingState({ ...facts, ...over })).toBe(state);
  });
});

describe("how long the answers are kept", () => {
  it("is what each country says", () => {
    expect(keptUntil("siba", "2027-01-03", null)).toBe("2028-01-04");
    // the year counts from the day after the departure was reported
    expect(keptUntil("siba", "2027-01-03", "2027-01-05")).toBe("2028-01-06");
    // reporting both dates on arrival does not shorten it
    expect(keptUntil("siba", "2027-01-03", "2026-12-29")).toBe("2028-01-04");
    expect(keptUntil("ses", "2027-01-03", "2026-12-29")).toBe("2030-01-03");
    expect(keptUntil("ses", "2028-02-29", null)).toBe("2031-02-28");
    expect(keptUntil("police_form", "2027-01-03", null)).toBe("2027-07-06");
    expect(keptUntil("alloggiati", "2027-01-03", "2026-12-29")).toBe("2026-12-29");
    expect(keptUntil("alloggiati", "2027-01-03", null)).toBe("2027-02-02");
    expect(keptUntil(null, "2027-01-03", null)).toBe("2027-02-02");
  });

  it("is never less than the stay, but in Italy once the report is sent", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("siba" as const, "ses" as const, "police_form" as const, null),
        day,
        fc.option(day),
        (authority, departure, filed) => {
          expect(keptUntil(authority, departure, filed) > departure).toBe(true);
        },
      ),
    );
  });
});

describe("what a listing asks", () => {
  it("is the hour and the names until the host changes it", () => {
    expect(parseCheckIn(null)).toEqual(DEFAULT_CHECK_IN);
    expect(parseCheckIn({ arrival: "yes", rules: { ask: true } })).toEqual(DEFAULT_CHECK_IN);
  });

  it("keeps what was stored", () => {
    const s: CheckInSettings = {
      arrival: false,
      names: true,
      register: true,
      registerFrom: "2026-12-27",
      rules: { ask: true, draw: false, texts: { en: "Be kind.", fr: "Soyez gentils." } },
      holdCode: true,
    };
    expect(parseCheckIn(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(rulesText(s, "fr-CA", "en")).toEqual({ locale: "fr", text: "Soyez gentils." });
    expect(rulesText(s, "de", "en")).toEqual({ locale: "en", text: "Be kind." });
    expect(rulesText(s, null, "ar")).toEqual({ locale: "en", text: "Be kind." });
    expect(rulesText(DEFAULT_CHECK_IN, "en", "en")).toBeNull();
  });

  it("starts on a day that exists, or counts every stay", () => {
    expect(parseCheckIn({ registerFrom: "2026-02-30" }).registerFrom).toBeNull();
    expect(parseCheckIn({ registerFrom: 20_261_227 }).registerFrom).toBeNull();
  });
});

describe("how far a guest is", () => {
  const all: CheckInSettings = {
    ...DEFAULT_CHECK_IN,
    register: true,
    rules: { ask: true, draw: true, texts: { en: "Be kind." } },
    holdCode: true,
  };
  const nothing = {
    arrivalTime: null,
    arrivalUnknown: false,
    coming: 2,
    people: [],
    signed: false,
  };

  it("goes one step at a time", () => {
    const first = checkInProgress(all, true, nothing);
    expect(first).toEqual({
      steps: [
        { step: "arrival", done: false },
        { step: "guests", done: false },
        { step: "rules", done: false },
      ],
      done: false,
      next: "arrival",
      guestsLeft: 2,
    });
    const one = checkPeople([complete("a")], stayIn("siba"));
    const second = checkInProgress(all, true, { ...nothing, arrivalUnknown: true, people: one });
    expect(second.next).toBe("guests");
    expect(second.guestsLeft).toBe(1);
    const both = checkPeople([complete("a"), complete("b")], stayIn("siba"));
    const third = checkInProgress(all, true, { ...nothing, arrivalTime: "18:30", people: both });
    expect(third.next).toBe("rules");
    expect(
      checkInProgress(all, true, { ...nothing, arrivalTime: "18:30", people: both, signed: true })
        .done,
    ).toBe(true);
  });

  it("asks nothing where nothing is switched on", () => {
    const none = { ...DEFAULT_CHECK_IN, arrival: false, names: false };
    expect(checkInProgress(none, false, nothing)).toEqual({
      steps: [],
      done: true,
      next: null,
      guestsLeft: 0,
    });
  });

  it("counts someone whose answers are not complete", () => {
    const people = checkPeople([complete("a"), guest("b", { firstName: "Ana" })], stayIn("siba"));
    expect(checkInProgress(all, true, { ...nothing, people }).guestsLeft).toBe(1);
  });

  it("holds the door code only where the host wants it, and until they let the guest in", () => {
    expect(codeHeld(all, { done: false }, false)).toBe(true);
    expect(codeHeld(all, { done: false }, true)).toBe(false);
    expect(codeHeld(all, { done: true }, false)).toBe(false);
    expect(codeHeld(DEFAULT_CHECK_IN, { done: false }, false)).toBe(false);
  });
});
