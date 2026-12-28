import {
  nextSteps,
  stayMoney,
  type CollectionHistory,
  type NextSteps,
  type PaymentProvider,
  type StayMoney,
} from "@pms/core";
import { DrizzlePaymentPlanRepository, type KeptCardRow, type StayFacts, type Tx } from "@pms/db";
import { paymentsFor } from "../sample/sandbox.js";
import { moneyRepo, type GuestMoneyDeps } from "./shared.js";
import { guestsCanPay, mayAskForMoney } from "./write.js";

const NEVER: CollectionHistory = {
  asks: 0,
  lastAskOn: null,
  lastNoticeOn: null,
  refusals: 0,
  lastTryOn: null,
  lastFailure: null,
};

/** A stay with its money worked out, and what happens by itself next. */
export interface Outlook {
  stay: StayFacts;
  money: StayMoney;
  history: CollectionHistory;
  card: KeptCardRow | null;
  /** This guest may be written to by itself. */
  write: boolean;
  /** Null when nothing is asked for by itself. */
  next: NextSteps | null;
}

/**
 * What happens by itself next for each of these stays: the job that charges and writes, the
 * reservation, Today and the Financials page all read it here, so that none of them can promise
 * something another does not do.
 */
export async function outlook(
  deps: Pick<GuestMoneyDeps, "payments">,
  tx: Tx,
  orgId: string,
  stays: readonly StayFacts[],
  known: { provider?: PaymentProvider } = {},
): Promise<Outlook[]> {
  if (stays.length === 0) return [];
  const repo = moneyRepo(tx, orgId);
  const provider = known.provider ?? (await paymentsFor(tx, orgId, deps.payments));
  const cards = provider.chargeKept
    ? await repo.keptCards(stays.map((s) => s.bookingId))
    : new Map<string, KeptCardRow>();
  const history = await repo.history(stays);
  const writes =
    (await guestsCanPay(deps, tx, orgId)) &&
    (await new DrizzlePaymentPlanRepository(tx, orgId).reminders());
  const silent = writes ? await repo.silentProperties() : new Set<string>();
  return stays.map((stay) => {
    const kept = cards.get(stay.bookingId);
    const card = kept?.provider === provider.kind ? kept : null;
    const money = stayMoney(stay, stay.today);
    const h = history.get(stay.bookingId) ?? NEVER;
    const may = mayAskForMoney(stay);
    const write = may && writes && !silent.has(stay.propertyId);
    return {
      stay,
      money,
      history: h,
      card,
      write,
      next: may ? nextSteps(money, h, { charge: card !== null, write }) : null,
    };
  });
}

export interface GuestOwing extends Outlook {
  amountMinor: number;
  /** The day it fell due; null for a fee without one. */
  since: string | null;
  turn: "charge" | "ask" | "person";
}

/** Who should have paid by now, the longest overdue first. */
export async function guestsOwing(
  deps: Pick<GuestMoneyDeps, "payments" | "clock">,
  tx: Tx,
  orgId: string,
): Promise<GuestOwing[]> {
  const stays = await moneyRepo(tx, orgId).owing(deps.clock.now().toString());
  return (await outlook(deps, tx, orgId, stays))
    .map((o): GuestOwing => ({
      ...o,
      amountMinor: o.money.owed.nowMinor,
      since: o.money.owed.since,
      turn: o.next?.chargeOn ? "charge" : o.next?.askOn ? "ask" : "person",
    }))
    .sort(
      (a, b) =>
        (a.since ?? "").localeCompare(b.since ?? "") ||
        b.amountMinor - a.amountMinor ||
        a.stay.bookingId.localeCompare(b.stay.bookingId),
    );
}
