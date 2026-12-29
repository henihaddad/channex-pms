import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { moneyMoves, unplannedMinor, type PaymentEntry, type PlannedEntry } from "./money-moves.js";

const paid = (id: string, amountMinor: number, over: Partial<PaymentEntry> = {}): PaymentEntry => ({
  id,
  method: "card",
  amountMinor,
  state: "captured",
  receivedAt: "2027-03-01T10:00:00Z",
  ...over,
});
const planned = (
  id: string,
  dueOn: string,
  amountMinor: number,
  over: Partial<PlannedEntry> = {},
): PlannedEntry => ({
  id,
  kind: "rule",
  ruleId: "balance",
  name: "Balance",
  note: null,
  dueOn,
  amountMinor,
  state: "scheduled",
  paymentId: null,
  attempts: 0,
  lastError: null,
  asks: 0,
  askedAt: null,
  ...over,
});

describe("moneyMoves", () => {
  it("tells what came in, what went back and what is still to come, in that order", () => {
    const moves = moneyMoves(
      [
        paid("back", -5_000, {
          state: "refunded",
          refundOf: "deposit",
          reason: "Broken heating",
          receivedAt: "2027-03-05T10:00:00Z",
          providerRef: "re_1",
        }),
        paid("deposit", 30_000, { providerRef: "pi_1" }),
      ],
      [
        planned("late", "2027-04-20", 40_000),
        planned("soon", "2027-04-01", 30_000, { kind: "request", note: "Extra bed" }),
        planned("first", "2027-03-01", 30_000, {
          ruleId: "deposit",
          name: "Deposit",
          state: "paid",
          paymentId: "deposit",
        }),
        planned("dropped", "2027-03-02", 9_900, { state: "cancelled" }),
      ],
      "2027-04-10",
    );
    expect(moves.map((m) => [m.kind, m.id])).toEqual([
      ["received", "deposit"],
      ["returned", "back"],
      ["planned", "soon"],
      ["planned", "late"],
    ]);
    expect(moves[0]).toMatchObject({
      amountMinor: 30_000,
      leftMinor: 25_000,
      byProcessor: true,
      reason: { request: false, ruleId: "deposit", name: "Deposit" },
    });
    expect(moves[1]).toMatchObject({
      amountMinor: 5_000,
      why: "Broken heating",
      state: "done",
      refused: null,
    });
    expect(moves[2]).toMatchObject({ overdue: true, reason: { request: true, note: "Extra bed" } });
    expect(moves[3]).toMatchObject({ overdue: false });
  });

  it("tells what was kept for damage from what was paid for the stay", () => {
    const moves = moneyMoves(
      [paid("stay", 50_000), paid("lamp", 5_000, { reason: "Broken lamp" })],
      [],
      "2027-04-10",
      new Set(["lamp"]),
    );
    expect(moves).toMatchObject([
      { id: "stay", damage: null },
      { id: "lamp", kind: "received", amountMinor: 5_000, damage: "Broken lamp" },
    ]);
  });

  it("counts money on its way back as gone, and what the processor refused as still here", () => {
    const back = (id: string, amountMinor: number, over: Partial<PaymentEntry>) =>
      paid(id, -amountMinor, { refundOf: "p", receivedAt: "2027-03-05T10:00:00Z", ...over });
    const moves = moneyMoves(
      [
        paid("p", 30_000, { providerRef: "pi_1" }),
        back("a", 5_000, { state: "refunding" }),
        back("b", 7_000, { state: "failed", lastError: "charge_disputed" }),
        back("c", 2_000, { state: "failed", lastError: "no answer" }),
      ],
      [],
      "2027-04-10",
    );
    expect(moves).toMatchObject([
      { id: "p", leftMinor: 25_000 },
      { id: "a", state: "way", byProcessor: true, refused: null },
      { id: "b", state: "refused", byProcessor: true, refused: "disputed" },
      { id: "c", state: "refused", refused: "silent" },
    ]);
  });

  it("reads a payment that was only marked refunded, as older ones were", () => {
    const [m] = moneyMoves([paid("old", 8_000, { state: "refunded" })], [], "2027-04-10");
    expect(m).toMatchObject({ kind: "returned", amountMinor: 8_000 });
  });

  it("never offers to give back more than a payment brought", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.array(fc.integer({ min: 1, max: 200_000 }), { maxLength: 6 }),
        (amount, parts) => {
          const moves = moneyMoves(
            [
              paid("p", amount),
              ...parts.map((part, i) =>
                paid(`r${String(i)}`, -part, { state: "refunded", refundOf: "p" }),
              ),
            ],
            [],
            "2027-04-10",
          );
          const p = moves.find((m) => m.id === "p");
          const back = parts.reduce((a, b) => a + b, 0);
          return p?.kind === "received" && p.leftMinor === Math.max(0, amount - back);
        },
      ),
    );
  });
});

describe("unplannedMinor", () => {
  it("is what is owed beyond the plan, and nothing when the plan asks for it all", () => {
    const moves = moneyMoves([], [planned("a", "2027-05-01", 30_000)], "2027-04-10");
    expect(unplannedMinor(50_000, moves)).toBe(20_000);
    expect(unplannedMinor(30_000, moves)).toBe(0);
    expect(unplannedMinor(-1_000, moves)).toBe(0);
  });
});
