import { cardRefusal, type CardRefusal } from "../booking-engine/payment-port.js";
import { refundRefusal, type RefundRefusal } from "../operations/refund.js";
import type { PaymentMethod, PaymentState } from "../operations/types.js";

/**
 * A booking's payments as one list (spec 08 §8.2, Money): what came in, what went back and what
 * is still to come. A host reads "€300 paid, €700 due on 24 May", not a ledger beside a schedule.
 */

export interface PaymentEntry {
  id: string;
  method: PaymentMethod;
  /** Negative for money that went back to the guest. */
  amountMinor: number;
  state: PaymentState;
  receivedAt: string;
  reason?: string;
  /** For a refund: the payment it gives back. */
  refundOf?: string;
  /** The processor's reference, when it took the money. */
  providerRef?: string;
  /** Why the processor would not give it back. */
  lastError?: string;
}

/** An amount of the booking's plan: worked out from its payment plan, or asked for by a person. */
export interface PlannedEntry {
  id: string;
  kind: "rule" | "request";
  /** The payment of the plan it comes from. */
  ruleId: string | null;
  name: string;
  /** What the guest was told it is for. */
  note: string | null;
  dueOn: string;
  amountMinor: number;
  state: "scheduled" | "paid" | "failed" | "cancelled";
  /** The payment that settled it. */
  paymentId: string | null;
  attempts: number;
  lastError: string | null;
  asks: number;
  askedAt: string | null;
}

/** What an amount was for: a payment of the plan, or the words of whoever asked. */
export interface MoneyReason {
  request: boolean;
  ruleId: string | null;
  name: string;
  note: string | null;
}

export type MoneyMove =
  | {
      kind: "received";
      id: string;
      at: string;
      method: PaymentMethod;
      amountMinor: number;
      /** What can still go back: the payment less what already did. */
      leftMinor: number;
      /** The processor took it, so the processor gives it back. */
      byProcessor: boolean;
      reason: MoneyReason | null;
      /** Kept of the damage deposit, and what for. */
      damage: string | null;
    }
  | {
      kind: "returned";
      id: string;
      at: string;
      method: PaymentMethod;
      amountMinor: number;
      byProcessor: boolean;
      why: string | null;
      /**
       * `way`: the processor was asked, and has not said that it is done. `refused`: it would not do
       * it, so the guest does not have it.
       */
      state: "done" | "way" | "refused";
      refused: RefundRefusal | null;
    }
  | {
      kind: "planned";
      id: string;
      dueOn: string;
      amountMinor: number;
      reason: MoneyReason;
      overdue: boolean;
      asks: number;
      askedAt: string | null;
      /** Why the guest's card was refused, when it was, and how often it has been tried. */
      refused: CardRefusal | null;
      attempts: number;
    };

const STATE_OF = { refunding: "way", refunded: "done", failed: "refused" } as const;

const reasonOf = (p: PlannedEntry): MoneyReason => ({
  request: p.kind === "request",
  ruleId: p.ruleId,
  name: p.name,
  note: p.note,
});

/** Money received and given back in the order it happened, then what is still to come by its day. */
export function moneyMoves(
  payments: readonly PaymentEntry[],
  planned: readonly PlannedEntry[],
  /** The property's day. */
  today: string,
  /** The payments that were kept of a damage deposit. */
  fromDeposit: ReadonlySet<string> = new Set(),
): MoneyMove[] {
  const given = new Map<string, number>();
  for (const p of payments)
    if (p.refundOf && p.amountMinor < 0 && p.state !== "failed")
      given.set(p.refundOf, (given.get(p.refundOf) ?? 0) - p.amountMinor);
  const past = payments.flatMap((p): MoneyMove[] => {
    const byProcessor = p.providerRef !== undefined;
    if (p.state === "captured") {
      const settled = planned.find((x) => x.paymentId === p.id);
      return [
        {
          kind: "received",
          id: p.id,
          at: p.receivedAt,
          method: p.method,
          amountMinor: p.amountMinor,
          leftMinor: Math.max(0, p.amountMinor - (given.get(p.id) ?? 0)),
          byProcessor,
          reason: settled ? reasonOf(settled) : null,
          damage: fromDeposit.has(p.id) ? (p.reason ?? "") : null,
        },
      ];
    }
    return [
      {
        kind: "returned",
        id: p.id,
        at: p.receivedAt,
        method: p.method,
        amountMinor: Math.abs(p.amountMinor),
        // only the processor can be waited for, or refuse
        byProcessor: byProcessor || p.state !== "refunded",
        why: p.reason ?? null,
        state: STATE_OF[p.state],
        refused: p.state === "failed" ? refundRefusal(p.lastError ?? "") : null,
      },
    ];
  });
  const open = planned.filter((p) => p.state === "scheduled" || p.state === "failed");
  return [
    ...past.sort((a, b) => time(a).localeCompare(time(b))),
    ...open
      .map((p): MoneyMove => ({
        kind: "planned",
        id: p.id,
        dueOn: p.dueOn,
        amountMinor: p.amountMinor,
        reason: reasonOf(p),
        overdue: p.dueOn < today,
        asks: p.asks,
        askedAt: p.askedAt,
        refused: p.lastError === null ? null : cardRefusal(p.lastError),
        attempts: p.attempts,
      }))
      .sort((a, b) => time(a).localeCompare(time(b))),
  ];
}

const time = (m: MoneyMove): string => (m.kind === "planned" ? m.dueOn : m.at);

/** What is owed and in no plan: the guest pays it at the property, or somebody asks for it. */
export function unplannedMinor(dueMinor: number, moves: readonly MoneyMove[]): number {
  const planned = moves.reduce((n, m) => n + (m.kind === "planned" ? m.amountMinor : 0), 0);
  return Math.max(0, dueMinor - planned);
}
