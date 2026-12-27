import type { Clock, Crypto, PaymentProvider } from "@pms/core";
import { DrizzleOwnerRepository, type StayFacts, type Tx } from "@pms/db";
import { guestsOwing } from "./guest-money/owing.js";
import { guestContact, moneyRepo } from "./guest-money/shared.js";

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
  period: string;
  netMinor: number;
  currency: string;
}
/** A stay in a list of money: who, where and how much. */
interface StayRow {
  bookingId: string;
  reference: string;
  /** Null when the channel gave no name. */
  guest: string | null;
  property: string;
  amountMinor: number;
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
  /** Guests who should have paid by now, the longest overdue first. */
  guestsOwing: Array<
    StayRow & {
      /** The day it fell due; null for a fee without one. */
      since: string | null;
      asks: number;
      /** What happens by itself: the card is tried or the guest is asked again; otherwise a person's turn. */
      next: "charge" | "ask" | "person";
      /** The day of it; null when it is a person's turn. */
      nextOn: string | null;
    }
  >;
  /** Guests who have paid more than their stay costs, or whose refund the bank refused. */
  toGiveBack: StayRow[];
}

const netDue = (s: { totals: Record<string, number> }): number => Number(s.totals.netDue ?? 0);
const summarise = (s: {
  id: string;
  ownerName: string;
  periodFrom: string;
  totals: Record<string, number>;
  currency: string;
}): StatementSummary => ({
  id: s.id,
  owner: s.ownerName,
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
  const [drafts, approved, sent, expenses, paidPayouts] = await Promise.all([
    owners.statements({ state: "draft" }),
    owners.statements({ state: "approved" }),
    owners.statements({ state: "sent" }),
    owners.listExpenses({ state: "submitted" }),
    owners.payouts({ state: "paid" }),
  ]);
  const openPayouts = (
    await Promise.all(
      ["pending", "awaiting_approval", "failed"].map((state) => owners.payouts({ state })),
    )
  ).flat();
  // a statement the owner has seen with no payout row at all is owed money just as loudly
  const settled = new Set([...paidPayouts, ...openPayouts].map((p) => p.statementId));
  const row = async (
    s: Pick<StayFacts, "bookingId" | "reference" | "guestId" | "propertyTitle" | "currency">,
    amountMinor: number,
  ): Promise<StayRow> => ({
    bookingId: s.bookingId,
    reference: s.reference,
    guest: (await guestContact(deps, tx, s.guestId)).name || null,
    property: s.propertyTitle,
    amountMinor,
    currency: s.currency,
  });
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
    guestsOwing: await Promise.all(
      (await guestsOwing(deps, tx, orgId)).slice(0, 25).map(async (o) => ({
        ...(await row(o.stay, o.amountMinor)),
        since: o.since,
        asks: o.history.asks,
        next: o.turn,
        nextOn: o.next?.chargeOn ?? o.next?.askOn ?? null,
      })),
    ),
    toGiveBack: await Promise.all(
      (await moneyRepo(tx, orgId).owedBack(deps.clock.now().toString()))
        .slice(0, 25)
        .map((s) => row(s, s.backMinor)),
    ),
  };
}
