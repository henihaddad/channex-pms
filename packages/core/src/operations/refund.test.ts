import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { countsFor } from "./billing.js";
import { discountIn, planRefund, refundable } from "./refund.js";
import type { Payment } from "./types.js";

const pay = (over: Omit<Partial<Payment>, "id"> & { id: string }): Payment =>
  ({
    method: "card",
    amountMinor: 10_000,
    receivedAt: "2027-01-01T10:00:00Z",
    state: "captured",
    ...over,
  }) as Payment;

describe("countsFor: the one definition of money received (spec 08 §8.9)", () => {
  it("counts money in, takes off money given back, and nothing else", () => {
    expect(countsFor({ state: "captured", amountMinor: 500 })).toBe(500);
    expect(countsFor({ state: "refunded", amountMinor: -200 })).toBe(-200);
    // how a whole refund was kept before it had a row of its own: in and out again
    expect(countsFor({ state: "refunded", amountMinor: 500 })).toBe(0);
    for (const state of ["held", "released", "refunding", "failed"] as const)
      expect(countsFor({ state, amountMinor: state === "held" ? 500 : -500 })).toBe(0);
  });
});

describe("planRefund (spec 08 §8.9)", () => {
  const card1 = pay({ id: "c1", providerRef: "pi_1", receivedAt: "2027-01-01T10:00:00Z" });
  const card2 = pay({
    id: "c2",
    providerRef: "pi_2",
    amountMinor: 20_000,
    receivedAt: "2027-02-01T10:00:00Z",
  });
  const cash = pay({
    id: "h",
    method: "cash",
    amountMinor: 5_000,
    receivedAt: "2027-03-01T10:00:00Z",
  });

  it("goes back to the cards first, the latest first, and by hand for the rest", () => {
    expect(planRefund([card1, card2, cash], 32_000)).toEqual({
      parts: [
        { paymentId: "c2", method: "card", amountMinor: 20_000, toCard: true },
        { paymentId: "c1", method: "card", amountMinor: 10_000, toCard: true },
        { paymentId: "h", method: "cash", amountMinor: 2_000, toCard: false },
      ],
      shortMinor: 0,
    });
  });

  it("never gives the same money back twice, also while a refund is on its way", () => {
    const back = [
      pay({ id: "r1", amountMinor: -15_000, state: "refunding", refundOf: "c2" as never }),
      pay({ id: "r2", amountMinor: -1_000, state: "refunded", refundOf: "c1" as never }),
      // refused by the processor: that money is still here
      pay({ id: "r3", amountMinor: -9_000, state: "failed", refundOf: "c1" as never }),
    ];
    expect(refundable([card1, card2, ...back]).map((p) => [p.id, p.leftMinor])).toEqual([
      ["c2", 5_000],
      ["c1", 9_000],
    ]);
    expect(planRefund([card1, card2, ...back], 50_000).shortMinor).toBe(36_000);
  });

  it("takes a refund that names no payment off the oldest card payment", () => {
    const old = pay({ id: "r", amountMinor: -12_000, state: "refunded", providerRef: "re_1" });
    expect(refundable([cash, card2, card1, old]).map((p) => [p.id, p.leftMinor])).toEqual([
      ["h", 5_000],
      ["c2", 18_000],
    ]);
  });

  it("leaves what the channel paid the host alone, but not its card once we charged it", () => {
    const payout = pay({ id: "o", method: "ota_collected" });
    const noted = pay({ id: "v", method: "virtual_card" });
    const charged = pay({ id: "w", method: "virtual_card", providerRef: "pi_9" });
    expect(refundable([payout, noted, charged, cash]).map((p) => p.id)).toEqual(["h", "w"]);
    expect(planRefund([payout, noted], 100)).toEqual({ parts: [], shortMinor: 100 });
  });

  it("gives back exactly what is asked, up to what is there", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            amountMinor: fc.integer({ min: 1, max: 50_000 }),
            byCard: fc.boolean(),
            back: fc.option(fc.integer({ min: 1, max: 60_000 }), { nil: null }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.nat(200_000),
        (rows, ask) => {
          const payments = rows.flatMap((r, i) => [
            pay({
              id: `p${String(i)}`,
              amountMinor: r.amountMinor,
              receivedAt: `2027-01-0${String(i + 1)}T00:00:00Z`,
              ...(r.byCard ? { providerRef: `pi_${String(i)}` } : { method: "cash" }),
            }),
            ...(r.back === null
              ? []
              : [
                  pay({
                    id: `r${String(i)}`,
                    amountMinor: -Math.min(r.back, r.amountMinor),
                    state: "refunded",
                    refundOf: `p${String(i)}` as never,
                  }),
                ]),
          ]);
          const there = payments.reduce((n, p) => n + countsFor(p), 0);
          const plan = planRefund(payments, ask);
          const back = plan.parts.reduce((n, p) => n + p.amountMinor, 0);
          expect(back + plan.shortMinor).toBe(ask);
          expect(back).toBe(Math.min(ask, there));
          expect(plan.parts.every((p) => p.amountMinor > 0)).toBe(true);
          // after it, what is left is what is left
          const after = [
            ...payments,
            ...plan.parts.map((p, i) =>
              pay({
                id: `x${String(i)}`,
                amountMinor: -p.amountMinor,
                state: "refunding",
                refundOf: p.paymentId as never,
              }),
            ),
          ];
          expect(refundable(after).reduce((n, p) => n + p.leftMinor, 0)).toBe(there - back);
        },
      ),
    );
  });
});

describe("discountIn", () => {
  it("lowers the price only by what the guest had not paid too much", () => {
    expect(discountIn(5_000, 0)).toBe(5_000);
    expect(discountIn(5_000, 5_000)).toBe(0);
    expect(discountIn(5_000, 3_000)).toBe(2_000);
    expect(discountIn(5_000, -900)).toBe(5_000);
  });
});
