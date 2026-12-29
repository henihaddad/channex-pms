import type { Crypto } from "@pms/core";
import { DrizzleOwnerRepository, inTurn, type PayoutRow, type Tx } from "@pms/db";

/**
 * Everything about owners' money that is waiting on a person (spec 11 §11.5b); what guests still
 * pay is `guestsOwing`, and what they have to come `moneyToGiveBack`.
 *
 * Composed from the repositories the owner pages already read, so a figure here can never disagree
 * with the page it links to. Nothing is computed twice: the statement net is the statement's own
 * `netDue`.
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
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
): Promise<MoneyQueue> {
  const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
  const [drafts, approved, sent, expenses] = await inTurn([
    () => owners.statements({ state: "draft" }),
    () => owners.statements({ state: "approved" }),
    () => owners.statements({ state: "sent" }),
    () => owners.listExpenses({ state: "submitted" }),
  ]);
  const payouts = (
    await inTurn(
      ["paid", "in_transit", "pending", "awaiting_approval", "failed"].map(
        (state) => () => owners.payouts({ state }),
      ),
    )
  ).flat();
  // one that failed needs somebody until another one has taken its place
  const replaced = (p: PayoutRow) =>
    payouts.some((q) => q.statementId === p.statementId && q.createdAt > p.createdAt);
  const openPayouts = payouts.filter((p) =>
    p.state === "failed" ? !replaced(p) : p.state !== "paid" && p.state !== "in_transit",
  );
  // a statement the owner has seen with no payout row at all is owed money just as loudly
  const settled = new Set(payouts.map((p) => p.statementId));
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
  };
}
