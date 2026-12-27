import type { Clock, Crypto, PaymentProvider } from "@pms/core";
import { DrizzleOwnerRepository, inTurn, type Tx } from "@pms/db";
import {
  guestsToChase,
  guestsToPayBack,
  type GuestGetsBack,
  type GuestOwes,
  type Listed,
} from "./guest-money/queue.js";

/**
 * Everything about money that is waiting on a person (spec 11 §11.5b).
 *
 * Composed from the repositories the owner and reservation pages already read, so a
 * figure here can never disagree with the page it links to. Nothing is computed twice:
 * the statement net is the statement's own `netDue`, and what a guest owes is `stayMoney`'s
 * answer, the same the reservation and the guest's own page show.
 */

interface StatementSummary {
  id: string;
  owner: string;
  property: string;
  period: string;
  netMinor: number;
  currency: string;
}

export interface MoneyQueue {
  /** Drafts a human still has to read (STMT-4). */
  statementsToApprove: StatementSummary[];
  /** Approved and not yet sent to the owner. */
  statementsToSend: StatementSummary[];
  /** An owner is owed: a payout to start, to second-approve, that failed, or nothing recorded at all. */
  payoutsToRecord: Array<{
    id: string;
    owner: string;
    amountMinor: number;
    currency: string;
    state: string;
  }>;
  /** Expenses that cannot reach a statement until approved (EXP-1). */
  expensesToApprove: Array<{
    id: string;
    property: string;
    description: string;
    amountMinor: number;
    currency: string;
  }>;
  guestsOwing: Listed<GuestOwes>;
  toGiveBack: Listed<GuestGetsBack>;
}

const netDue = (s: { totals: Record<string, number> }): number => Number(s.totals.netDue ?? 0);
const summarise = (s: {
  id: string;
  ownerName: string;
  propertyTitle: string;
  periodFrom: string;
  totals: Record<string, number>;
  currency: string;
}): StatementSummary => ({
  id: s.id,
  owner: s.ownerName,
  property: s.propertyTitle,
  period: s.periodFrom.slice(0, 7),
  netMinor: netDue(s),
  currency: s.currency,
});

export async function moneyQueue(
  deps: { crypto: Crypto; clock: Clock; payments: PaymentProvider },
  tx: Tx,
  orgId: string,
): Promise<MoneyQueue> {
  const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
  const drafts = await owners.statements({ state: "draft" });
  const approved = await owners.statements({ state: "approved" });
  const sent = await owners.statements({ state: "sent" });
  const expenses = await owners.listExpenses({ state: "submitted" });
  const paidPayouts = await owners.payouts({ state: "paid" });
  const openPayouts = (
    await inTurn(["pending", "awaiting_approval", "failed"], (state) => owners.payouts({ state }))
  ).flat();
  // a statement the owner has seen with no payout row at all is owed money just as loudly
  const settled = new Set([...paidPayouts, ...openPayouts].map((p) => p.statementId));
  return {
    statementsToApprove: drafts.map(summarise),
    statementsToSend: approved.map(summarise),
    payoutsToRecord: [
      ...openPayouts.map((p) => ({
        id: p.statementId,
        owner: p.ownerName,
        amountMinor: p.amountMinor,
        currency: p.currency,
        state: p.state,
      })),
      ...sent
        .filter((s) => !settled.has(s.id))
        .map((s) => ({
          id: s.id,
          owner: s.ownerName,
          amountMinor: netDue(s),
          currency: s.currency,
          state: "unrecorded",
        })),
    ],
    expensesToApprove: expenses.map((e) => ({
      id: e.id,
      property: e.propertyTitle,
      description: e.vendor ? `${e.vendor} — ${e.description}` : e.description,
      amountMinor: e.amountMinor,
      currency: e.currency,
    })),
    guestsOwing: await guestsToChase(deps, tx, orgId, { limit: 25 }),
    toGiveBack: await guestsToPayBack(deps, tx, orgId, { limit: 25 }),
  };
}
