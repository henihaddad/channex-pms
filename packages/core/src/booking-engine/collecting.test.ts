import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import {
  decentHour,
  LETTERS,
  nextSteps,
  TOLD_DAYS_BEFORE,
  triedAgain,
  type ToCollect,
} from "./collecting.js";

/** €210.00 due on 11 May, of a stay that was booked in March. */
const amount = (over: Partial<ToCollect> = {}): ToCollect => ({
  dueOn: "2026-05-11",
  amountMinor: 21_000,
  bookedOn: "2026-03-01",
  card: false,
  write: true,
  tries: 0,
  triedOn: null,
  refusal: null,
  asks: 0,
  askedOn: null,
  told: null,
  ...over,
});
const day = (iso: string, plus: number) => LocalDate.parse(iso).plusDays(plus).toString();

describe("nobody is written to at night", () => {
  it("from nine until eight in the evening", () => {
    expect([8, 9, 19, 20].map(decentHour)).toEqual([false, true, true, false]);
  });
});

describe("a guest without a card", () => {
  it("is asked on the day, three days later and four days after that; then it is our turn", () => {
    expect(nextSteps(amount(), "2026-05-01")).toEqual({
      chargeOn: null,
      tellOn: null,
      askOn: "2026-05-11",
      yours: false,
    });
    const after = (asks: number, askedOn: string, today: string) =>
      nextSteps(amount({ asks, askedOn }), today);
    expect(after(1, "2026-05-11", "2026-05-11").askOn).toBe("2026-05-14");
    expect(after(2, "2026-05-14", "2026-05-15").askOn).toBe("2026-05-18");
    expect(after(LETTERS, "2026-05-18", "2026-05-18")).toMatchObject({ askOn: null, yours: true });
  });

  it("a letter that was missed goes out today", () => {
    expect(nextSteps(amount(), "2026-05-20").askOn).toBe("2026-05-20");
    expect(nextSteps(amount({ asks: 1, askedOn: "2026-05-11" }), "2026-05-20").askOn).toBe(
      "2026-05-20",
    );
  });

  it("a link sent by hand before the day does not take the place of the letter on it", () => {
    const early = amount({ asks: 1, askedOn: "2026-04-20" });
    expect(nextSteps(early, "2026-05-02").askOn).toBe("2026-05-11");
  });

  it("is ours from the day it is due when they cannot be written to, and not before", () => {
    const quiet = amount({ write: false });
    expect(nextSteps(quiet, "2026-05-10")).toMatchObject({ askOn: null, yours: false });
    expect(nextSteps(quiet, "2026-05-11")).toMatchObject({ askOn: null, yours: true });
  });

  it("nobody is written to about what has been open for months", () => {
    expect(nextSteps(amount({ card: true }), "2026-07-01")).toEqual({
      chargeOn: null,
      tellOn: null,
      askOn: null,
      yours: true,
    });
  });
});

describe("a card that is kept", () => {
  const card = (over: Partial<ToCollect> = {}) => amount({ card: true, ...over });

  it("is charged on the day, and the guest hears so three days before", () => {
    expect(nextSteps(card(), "2026-05-01")).toEqual({
      chargeOn: "2026-05-11",
      tellOn: day("2026-05-11", -TOLD_DAYS_BEFORE),
      askOn: null,
      yours: false,
    });
    const told = (dueOn: string, amountMinor: number, today: string) =>
      nextSteps(card({ told: { dueOn, amountMinor } }), today).tellOn;
    // told, and so nothing is left to do but charge it
    expect(told("2026-05-11", 21_000, "2026-05-09")).toBeNull();
    // the stay got dearer since, or moved: they hear what holds now
    expect(told("2026-05-11", 18_000, "2026-05-10")).toBe("2026-05-10");
    expect(told("2026-04-02", 21_000, "2026-04-01")).toBe("2026-05-08");
    // on the day itself it is charged, not announced
    expect(nextSteps(card(), "2026-05-11")).toMatchObject({
      chargeOn: "2026-05-11",
      tellOn: null,
      yours: false,
    });
  });

  it("whoever booked less than three days before has just read it", () => {
    expect(nextSteps(card({ bookedOn: "2026-05-08" }), "2026-05-09").tellOn).toBeNull();
    expect(nextSteps(card({ bookedOn: "2026-05-07" }), "2026-05-07").tellOn).toBe("2026-05-08");
  });

  it("charges in silence where the guest is not written to", () => {
    expect(nextSteps(card({ write: false }), "2026-05-01")).toMatchObject({
      chargeOn: "2026-05-11",
      tellOn: null,
      askOn: null,
      yours: false,
    });
  });

  it("is tried again a little later each time, and the guest is asked for another way at once", () => {
    const refused = (tries: number, triedOn: string, over: Partial<ToCollect> = {}) =>
      nextSteps(card({ tries, triedOn, refusal: "insufficient_funds", ...over }), triedOn);
    expect(refused(1, "2026-05-11")).toEqual({
      chargeOn: "2026-05-12",
      tellOn: null,
      askOn: "2026-05-11",
      yours: false,
    });
    const days = ["2026-05-11"];
    for (let tries = 1; ; tries++) {
      const next = refused(tries, days.at(-1)!).chargeOn;
      if (next === null) break;
      days.push(next);
    }
    expect(triedAgain(5, "insufficient_funds")).toBe(true);
    expect(triedAgain(6, "insufficient_funds")).toBe(false);
    expect(days).toEqual([
      "2026-05-11",
      "2026-05-12",
      "2026-05-14",
      "2026-05-17",
      "2026-05-21",
      "2026-05-26",
    ]);
    // after the last letter it is ours, although the card is tried once more
    expect(refused(4, "2026-05-18", { asks: 3, askedOn: "2026-05-18" })).toEqual({
      chargeOn: "2026-05-22",
      tellOn: null,
      askOn: null,
      yours: true,
    });
  });

  it("is not tried again when the bank will say no tomorrow as well", () => {
    for (const refusal of ["expired_card", "incorrect_number", "authentication_required"])
      expect(nextSteps(card({ tries: 1, triedOn: "2026-05-11", refusal }), "2026-05-11")).toEqual({
        chargeOn: null,
        tellOn: null,
        askOn: "2026-05-11",
        yours: false,
      });
    expect(triedAgain(1, "expired_card")).toBe(false);
  });

  it("a charge by hand before the day changes nothing about the day, unless the card is dead", () => {
    const early = { tries: 1, triedOn: "2026-04-20" };
    expect(nextSteps(card({ ...early, refusal: "do_not_honor" }), "2026-05-11")).toMatchObject({
      chargeOn: "2026-05-11",
      askOn: null,
      yours: false,
    });
    expect(nextSteps(card({ ...early, refusal: "expired_card" }), "2026-05-01")).toMatchObject({
      chargeOn: null,
      askOn: "2026-05-11",
    });
  });
});

describe("whatever happened before", () => {
  const anyDay = fc.integer({ min: -60, max: 60 }).map((n) => day("2026-05-11", n));
  const any = fc.record({
    dueOn: anyDay,
    amountMinor: fc.integer({ min: 1, max: 100_000 }),
    bookedOn: anyDay,
    card: fc.boolean(),
    write: fc.boolean(),
    tries: fc.integer({ min: 0, max: 8 }),
    triedOn: fc.option(anyDay),
    refusal: fc.constantFrom(null, "expired_card", "insufficient_funds", "do_not_honor"),
    asks: fc.integer({ min: 0, max: 5 }),
    askedOn: fc.option(anyDay),
    told: fc.option(
      fc.record({ dueOn: anyDay, amountMinor: fc.integer({ min: 1, max: 100_000 }) }),
    ),
  });

  it("every step is today or later, and what is due is either on its way or somebody's", () => {
    fc.assert(
      fc.property(any, anyDay, (c, today) => {
        const s = nextSteps(c, today);
        for (const on of [s.chargeOn, s.tellOn, s.askOn]) if (on) expect(on >= today).toBe(true);
        if (c.dueOn > today) expect(s.yours).toBe(false);
        else expect(s.yours || s.chargeOn !== null || s.askOn !== null).toBe(true);
        // nobody is written to who may not be, and no card is charged that is not there
        if (!c.write) expect([s.tellOn, s.askOn]).toEqual([null, null]);
        if (!c.card) expect(s.chargeOn).toBeNull();
        // a guest hears of a charge before it, never on the day or after
        if (s.tellOn) expect(s.chargeOn !== null && s.tellOn < s.chargeOn).toBe(true);
      }),
    );
  });

  it("never goes on for ever: letters and tries come to an end", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (card, write) => {
        const c = amount({ card, write });
        let today = c.dueOn;
        let done = 0;
        for (let n = 0; n < 60; n++, today = day(today, 1)) {
          const s = nextSteps(c, today);
          if (s.chargeOn === today) {
            c.tries++;
            c.triedOn = today;
            c.refusal = "insufficient_funds";
            done++;
          }
          if (nextSteps(c, today).askOn === today) {
            c.asks++;
            c.askedOn = today;
            done++;
          }
        }
        expect(done).toBe((card ? 6 : 0) + (write ? LETTERS : 0));
        expect(nextSteps(c, today)).toMatchObject({ chargeOn: null, askOn: null, yours: true });
      }),
      { numRuns: 8 },
    );
  });
});
