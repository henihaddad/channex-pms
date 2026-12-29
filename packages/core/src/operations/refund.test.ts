import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  mayHaveGone,
  NEVER_WENT,
  NOBODY_KNOWS,
  planRefund,
  refundRefusal,
  stepsFor,
  withDiscount,
  worthAnotherTry,
  type RefundSource,
} from "./refund.js";

const source = (id: string, leftMinor: number, over: Partial<RefundSource> = {}): RefundSource => ({
  id,
  leftMinor,
  byCard: true,
  forDamage: false,
  receivedAt: "2027-03-01T10:00:00Z",
  ...over,
});

describe("planRefund", () => {
  it("takes the cards first, the newest of them first, then what came by hand, and damage last", () => {
    const { parts, shortMinor } = planRefund(
      [
        source("cash", 5_000, { byCard: false, receivedAt: "2027-03-09T10:00:00Z" }),
        source("lamp", 4_000, { forDamage: true, receivedAt: "2027-03-10T10:00:00Z" }),
        source("deposit", 30_000),
        source("rest", 20_000, { receivedAt: "2027-03-05T10:00:00Z" }),
        source("gone", 0),
      ],
      58_000,
    );
    expect(parts.map((p) => [p.paymentId, p.amountMinor, p.byCard])).toEqual([
      ["rest", 20_000, true],
      ["deposit", 30_000, true],
      ["cash", 5_000, false],
      ["lamp", 3_000, true],
    ]);
    expect(shortMinor).toBe(0);
  });

  it("gives back every cent asked for or says what was never paid, and no payment more than it brought", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            leftMinor: fc.integer({ min: 0, max: 90_000 }),
            byCard: fc.boolean(),
            forDamage: fc.boolean(),
            day: fc.integer({ min: 1, max: 28 }),
          }),
          { maxLength: 6 },
        ),
        fc.integer({ min: 0, max: 400_000 }),
        fc.integer({ min: -5_000, max: 200_000 }),
        (rows, amount, credit) => {
          const sources = rows.map(({ day, ...r }, i) =>
            source(String(i), r.leftMinor, {
              ...r,
              receivedAt: `2027-03-${String(day).padStart(2, "0")}T10:00:00Z`,
            }),
          );
          const { parts, shortMinor } = planRefund(sources, amount);
          const total = parts.reduce((n, p) => n + p.amountMinor, 0);
          expect(total + shortMinor).toBe(amount);
          for (const p of parts) {
            expect(p.amountMinor).toBeGreaterThan(0);
            expect(p.amountMinor).toBeLessThanOrEqual(
              sources.find((s) => s.id === p.paymentId)!.leftMinor,
            );
          }
          // everything is used up before somebody is told that it is not there
          if (shortMinor > 0) expect(total).toBe(sources.reduce((n, s) => n + s.leftMinor, 0));
          const off = withDiscount(parts, credit);
          expect(off.reduce((n, p) => n + p.offMinor, 0)).toBe(
            Math.max(0, total - Math.max(0, credit)),
          );
          expect(off.every((p) => p.offMinor >= 0 && p.offMinor <= p.amountMinor)).toBe(true);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("withDiscount", () => {
  it("is what goes back beyond what the guest had too much, and damage comes off the damage", () => {
    const { parts } = planRefund(
      [source("stay", 10_000), source("lamp", 5_000, { forDamage: true })],
      12_000,
    );
    const off = (credit: number) => withDiscount(parts, credit).map((p) => p.offMinor);
    expect(parts.map((p) => p.forDamage)).toEqual([false, true]);
    expect(off(0)).toEqual([10_000, 2_000]);
    expect(off(4_000)).toEqual([6_000, 2_000]);
    expect(off(11_000)).toEqual([0, 1_000]);
    expect(off(12_000)).toEqual([0, 0]);
  });
});

describe("refundRefusal", () => {
  it("knows what a processor means, whether it says so at once or weeks later", () => {
    const means = (reason: string) => refundRefusal(reason);
    expect(means("balance_insufficient")).toBe("balance");
    expect(means("insufficient_funds")).toBe("balance");
    expect(means("charge_disputed")).toBe("disputed");
    expect(means("refund_disputed_payment")).toBe("disputed");
    expect(means("charge_for_pending_refund_disputed")).toBe("disputed");
    expect(means("charge_already_refunded")).toBe("already");
    expect(
      means("Refund amount (€50.00) is greater than unrefunded amount on charge (€20.00)"),
    ).toBe("already");
    expect(means("lost_or_stolen_card")).toBe("card");
    expect(means("expired_or_canceled_card")).toBe("card");
    expect(means("declined")).toBe("card");
    expect(means(NOBODY_KNOWS)).toBe("silent");
    expect(means("unknown")).toBe("other");
  });

  it("tries again only where another day can change the answer", () => {
    expect(["balance_insufficient", "unknown"].every(worthAnotherTry)).toBe(true);
    expect(
      ["charge_disputed", "charge_already_refunded", "lost_or_stolen_card", NOBODY_KNOWS].some(
        worthAnotherTry,
      ),
    ).toBe(false);
  });

  it("knows when somebody has to look first, because the guest may have it already", () => {
    const look = (reason: string) => mayHaveGone(refundRefusal(reason));
    expect([NOBODY_KNOWS, "charge_already_refunded"].map(look)).toEqual([true, true]);
    expect(["unknown", "insufficient_funds"].map(look)).toEqual([false, false]);
    expect(stepsFor(refundRefusal(NOBODY_KNOWS))).toEqual(["gone", "notGone"]);
    // once they have, it is one like any other that was refused
    expect(stepsFor(refundRefusal(NEVER_WENT))).toEqual(["byHand", "again"]);
    expect(worthAnotherTry(NEVER_WENT)).toBe(true);
  });
});
