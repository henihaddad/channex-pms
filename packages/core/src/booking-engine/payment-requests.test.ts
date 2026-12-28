import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  askedNow,
  attemptFor,
  linkFollowUp,
  lookAgainAt,
  remindsOn,
  type PaymentAttempt,
} from "./payment-requests.js";
import { LocalDate } from "../shared/local-date.js";

describe("what a payment link asks for (spec 10 §10.4c)", () => {
  it("follows the bill, and never asks for more than is open", () => {
    const balance = { kind: "balance", amountMinor: null, state: "open" } as const;
    expect(askedNow(balance, 33_000)).toEqual({ state: "open", amountMinor: 33_000 });
    expect(askedNow(balance, 40_000)).toEqual({ state: "open", amountMinor: 40_000 });
    expect(askedNow(balance, 0)).toEqual({ state: "settled" });
    expect(askedNow(balance, -500)).toEqual({ state: "settled" });
    const part = { kind: "part", amountMinor: 10_000, state: "open" } as const;
    expect(askedNow(part, 33_000)).toEqual({ state: "open", amountMinor: 10_000 });
    expect(askedNow(part, 4_000)).toEqual({ state: "open", amountMinor: 4_000 });
    expect(askedNow({ ...part, state: "paid" }, 33_000)).toEqual({ state: "paid" });
    expect(askedNow({ ...part, state: "withdrawn" }, 33_000)).toEqual({ state: "withdrawn" });
  });

  it("goes on with a payment under way, and starts anew after a refusal or for another sum", () => {
    const at = (number: number, state: PaymentAttempt["state"]): PaymentAttempt => ({
      number,
      state,
      amountMinor: 100,
      method: "visa",
      intentId: null,
    });
    const click = { amountMinor: 100, method: "visa" };
    expect(attemptFor([], click)).toEqual({ number: 1, begun: false });
    expect(attemptFor([at(1, "open")], click)).toEqual({ number: 1, begun: true });
    expect(attemptFor([at(1, "open")], { ...click, amountMinor: 120 }).number).toBe(2);
    expect(attemptFor([at(1, "open")], { ...click, method: "amex" }).number).toBe(2);
    expect(attemptFor([at(2, "failed"), at(1, "open")], click)).toEqual({
      number: 3,
      begun: false,
    });
  });

  it("looks again often at first, then less, and gives up after a week", () => {
    const hours = (n: number) => n * 3_600_000;
    expect(lookAgainAt(0, 0)).toBe(300_000);
    expect(lookAgainAt(0, hours(2))).toBe(hours(3));
    expect(lookAgainAt(0, hours(30))).toBe(hours(36));
    expect(lookAgainAt(0, hours(24 * 7))).toBeNull();
    fc.assert(
      fc.property(fc.nat({ max: hours(24 * 10) }), (age) => {
        const next = lookAgainAt(0, age);
        expect(next === null || next > age).toBe(true);
      }),
    );
  });
});

describe("a link that is not paid (spec 10 §10.4c)", () => {
  const link = { sentOn: "2026-10-01", remindedOn: null, toldOn: null, remind: true };
  const on = (today: string, over: Partial<typeof link | { remindedOn: string }> = {}) =>
    linkFollowUp({ ...link, ...over }, { arrival: "2026-10-20", today });

  it("reminds once after three days, and hands over two days later", () => {
    expect(on("2026-10-01")).toBeNull();
    expect(on("2026-10-03")).toBeNull();
    expect(on("2026-10-04")).toBe("remind");
    expect(on("2026-10-05", { remindedOn: "2026-10-04" })).toBeNull();
    expect(on("2026-10-06", { remindedOn: "2026-10-04" })).toBe("tell_team");
    expect(
      linkFollowUp(
        { ...link, toldOn: "2026-10-06" },
        { arrival: "2026-10-20", today: "2026-10-09" },
      ),
    ).toBeNull();
  });

  it("says beforehand on which day it will remind", () => {
    const day = (n: number) => LocalDate.parse("2026-10-01").plusDays(n).toString();
    fc.assert(
      fc.property(fc.integer({ min: -10, max: 30 }), fc.boolean(), (arrival, remind) => {
        const sent = { ...link, remind };
        const first = Array.from({ length: 40 }, (_, n) => day(n)).find(
          (today) => linkFollowUp(sent, { arrival: day(arrival), today }) !== null,
        )!;
        const next = linkFollowUp(sent, { arrival: day(arrival), today: first });
        expect(remindsOn(sent, day(arrival))).toBe(next === "remind" ? first : null);
      }),
    );
    expect(remindsOn({ ...link, remindedOn: "2026-10-04" }, "2026-10-20")).toBeNull();
    expect(remindsOn({ ...link, toldOn: "2026-10-04" }, "2026-10-20")).toBeNull();
  });

  it("does not remind when it was not asked to, but does not forget either", () => {
    expect(on("2026-10-05", { remind: false })).toBeNull();
    expect(on("2026-10-06", { remind: false })).toBe("tell_team");
  });

  it("hands over at once when the guest is about to arrive", () => {
    const late = { ...link, sentOn: "2026-10-18" };
    expect(linkFollowUp(late, { arrival: "2026-10-20", today: "2026-10-18" })).toBeNull();
    expect(linkFollowUp(late, { arrival: "2026-10-20", today: "2026-10-19" })).toBe("tell_team");
    // one that was sent after the stay has nothing to hurry for
    const after = { ...link, sentOn: "2026-10-24" };
    expect(linkFollowUp(after, { arrival: "2026-10-20", today: "2026-10-25" })).toBeNull();
    expect(linkFollowUp(after, { arrival: "2026-10-20", today: "2026-10-27" })).toBe("remind");
  });
});
