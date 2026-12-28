import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  billLines,
  cancellationSettlement,
  cancelledCharges,
  cancelledLine,
  folioBalance,
  paidOf,
  planByHand,
  planRefund,
  refundableOf,
} from "./billing.js";
import type { FolioLine, FolioLineKind, Payment } from "./types.js";
import { Id } from "../shared/id.js";

let clock = 0;
const pay = (amountMinor: number, more: Partial<Payment> = {}): Payment => ({
  id: Id.next(),
  method: "card",
  amountMinor,
  receivedAt: new Date(Date.UTC(2026, 0, 1) + clock++ * 60_000).toISOString(),
  state: "captured",
  online: true,
  ...more,
});
const back = (of: Payment, amountMinor: number): Payment =>
  pay(-amountMinor, { state: "refunded", refundOf: of.id, online: false });
const line = (kind: FolioLineKind, amountMinor: number, description: string = kind): FolioLine => ({
  id: Id.next(),
  kind,
  description,
  date: "2026-10-04",
  amountMinor,
});

describe("a refund", () => {
  it("is a payment of its own below zero: what is owed is what it was before the money came", () => {
    const card = pay(20_000);
    const lines = [line("room", 20_000)];
    expect(folioBalance(lines, [card]).balanceMinor).toBe(0);
    expect(folioBalance(lines, [card, back(card, 20_000)])).toEqual({
      chargesMinor: 20_000,
      paidMinor: 0,
      heldMinor: 0,
      balanceMinor: 20_000,
    });
  });

  it("never gives back more of a payment than came in with it", () => {
    const card = pay(20_000);
    const first = back(card, 5_000);
    expect(refundableOf(card, [card])).toBe(20_000);
    expect(refundableOf(card, [card, first])).toBe(15_000);
    expect(refundableOf(card, [card, first, back(card, 15_000)])).toBe(0);
    expect(refundableOf(first, [card, first])).toBe(0);
    expect(refundableOf(pay(9_000, { state: "held" }), [])).toBe(0);
  });

  it("does not let a channel's payout pay for what the guest owes here", () => {
    const payout = pay(18_000, { method: "ota_collected", online: false });
    const cityTax = pay(500, { method: "cash", online: false });
    expect(paidOf([payout, cityTax])).toBe(18_500);
    expect(paidOf([payout, cityTax], "property")).toBe(18_500);
    expect(paidOf([payout, cityTax], "ota")).toBe(500);
  });

  it("takes the newest card payment first, and leaves cash to a person", () => {
    const deposit = pay(10_000);
    const cash = pay(4_000, { method: "cash", online: false });
    const balance = pay(20_000);
    const all = [deposit, cash, balance];
    expect(planRefund(all, 25_000)).toEqual({
      online: [
        { paymentId: balance.id, amountMinor: 20_000 },
        { paymentId: deposit.id, amountMinor: 5_000 },
      ],
      byHandMinor: 0,
    });
    expect(planRefund(all, 34_000).byHandMinor).toBe(4_000);
    // asked for more than there is: everything goes back, and not a cent more
    expect(planRefund(all, 99_000).byHandMinor).toBe(4_000);
  });

  it("given back by hand comes off the cash first, and off the card when there is no other", () => {
    const card = pay(20_000);
    const cash = pay(4_000, { method: "cash", online: false });
    expect(planByHand([cash, card], 4_000)).toEqual([{ paymentId: cash.id, amountMinor: 4_000 }]);
    expect(planByHand([cash, card], 9_000)).toEqual([
      { paymentId: cash.id, amountMinor: 4_000 },
      { paymentId: card.id, amountMinor: 5_000 },
    ]);
    expect(planByHand([card, back(card, 20_000)], 9_000)).toEqual([]);
  });

  it("a charge that was taken off again is not on the bill a guest reads", () => {
    const late = line("extra", 2_000, "Late check-out, 13:00");
    const basket = line("extra", 1_500, "Welcome basket");
    const vat = line("tax", 210, "VAT");
    expect(
      billLines([
        basket,
        late,
        vat,
        line("extra", -2_000, cancelledLine(late.description)),
        basket,
        line("tax", -60, cancelledLine("VAT")),
      ]),
    ).toEqual([basket, { ...vat, amountMinor: 150 }, basket]);
  });

  it("adds up, whatever was paid and refunded before", () => {
    const payments = fc
      .array(
        fc.record({
          amount: fc.integer({ min: 1, max: 500_000 }),
          online: fc.boolean(),
          state: fc.constantFrom("captured" as const, "captured" as const, "held" as const),
          given: fc.double({ min: 0, max: 1, noNaN: true }),
        }),
        { maxLength: 6 },
      )
      .map((rows) =>
        rows.flatMap((r) => {
          const p = pay(r.amount, { online: r.online, state: r.state });
          const gone = Math.floor(r.amount * r.given);
          return r.state === "captured" && gone > 0 ? [p, back(p, gone)] : [p];
        }),
      );
    fc.assert(
      fc.property(payments, fc.integer({ min: -10, max: 2_000_000 }), (all, asked) => {
        const plan = planRefund(all, asked);
        const online = plan.online.reduce((a, r) => a + r.amountMinor, 0);
        expect(online + plan.byHandMinor).toBe(Math.min(Math.max(0, asked), paidOf(all)));
        for (const r of plan.online) {
          const p = all.find((x) => x.id === r.paymentId)!;
          expect(r.amountMinor).toBeGreaterThan(0);
          expect(r.amountMinor).toBeLessThanOrEqual(refundableOf(p, all));
        }
        expect(new Set(plan.online.map((r) => r.paymentId)).size).toBe(plan.online.length);
        const byHand = planByHand(all, asked).reduce((a, r) => a + r.amountMinor, 0);
        expect(byHand).toBe(Math.min(Math.max(0, asked), paidOf(all)));
      }),
    );
  });
});

describe("a cancellation", () => {
  const bill = [
    line("tax", 1_200, "VAT"),
    line("tourist_tax", 800, "City tax"),
    line("extra", 3_000, "Breakfast × 2"),
    line("extra", 2_500, "Late check-out until 14:00"),
    line("extra", -2_500, "Late check-out until 14:00: cancelled"),
  ];

  it("takes off what belonged to the stay, line by line, and nothing twice", () => {
    expect(cancelledCharges(bill)).toEqual([
      { kind: "tax", description: "VAT: cancelled", amountMinor: -1_200 },
      { kind: "tourist_tax", description: "City tax: cancelled", amountMinor: -800 },
      { kind: "extra", description: "Breakfast × 2: cancelled", amountMinor: -3_000 },
    ]);
  });

  it("free of charge gives everything back", () => {
    const card = pay(25_000);
    expect(
      cancellationSettlement({ lines: bill, payments: [card], feeMinor: 0, begun: false }),
    ).toMatchObject({ owedMinor: 0, backMinor: 25_000, onlineMinor: 25_000, dueMinor: 0 });
  });

  it("with a fee keeps the fee, and says what the guest still has to pay when it is more", () => {
    const deposit = pay(10_000);
    const s = (feeMinor: number) =>
      cancellationSettlement({ lines: bill, payments: [deposit], feeMinor, begun: false });
    expect(s(4_000)).toMatchObject({ owedMinor: 4_000, backMinor: 6_000, dueMinor: 0 });
    expect(s(30_000)).toMatchObject({ owedMinor: 30_000, backMinor: 0, dueMinor: 20_000 });
  });

  it("keeps the bill of a stay that has begun", () => {
    const lines = [...bill, line("room", 9_000), line("damage", 5_000)];
    const s = cancellationSettlement({
      lines,
      payments: [pay(40_000)],
      feeMinor: 0,
      begun: true,
    });
    expect(s.credits).toEqual([]);
    expect(s).toMatchObject({ owedMinor: 19_000, backMinor: 21_000 });
  });

  it("leaves nobody owing anybody once the money went back", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 300_000 }), { maxLength: 4 }),
        fc.array(
          fc.record({
            kind: fc.constantFrom<FolioLineKind>("extra", "tax", "tourist_tax", "adjustment"),
            amount: fc.integer({ min: -20_000, max: 60_000 }),
          }),
          { maxLength: 5 },
        ),
        fc.nat(400_000),
        fc.boolean(),
        (paid, charges, feeMinor, begun) => {
          const payments = paid.map((a) => pay(a));
          const lines = charges.map((c) => line(c.kind, c.amount));
          const s = cancellationSettlement({ lines, payments, feeMinor, begun });
          const billed = [...lines, ...s.credits].reduce((a, l) => a + l.amountMinor, 0) + feeMinor;
          expect(billed).toBe(s.owedMinor);
          expect(Math.min(s.backMinor, s.dueMinor)).toBe(0);
          // what they paid, less what goes back, is what they owed (or all they had paid so far)
          expect(s.paidMinor - s.backMinor + s.dueMinor).toBe(Math.max(0, s.owedMinor));
        },
      ),
    );
  });
});
