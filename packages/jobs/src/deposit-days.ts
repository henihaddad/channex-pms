import {
  planDeposit,
  type Clock,
  type DepositHow,
  type DepositPlan,
  type PaymentProvider,
} from "@pms/core";
import type { Deposit } from "@pms/db";
import { takesPayments } from "./asking.js";

/** Whether an amount can be blocked on a guest's card here, so that nothing is taken. */
export const canHold = (payments: PaymentProvider): boolean =>
  payments.release !== undefined && payments.checkout !== "redirect";

/** The day it is where the deposit's place is. */
export const depositToday = (deps: { clock: Clock }, d: Pick<Deposit, "timezone">): string =>
  deps.clock.today(d.timezone).toString();

/** The days of a deposit nobody has left yet; `keptCard` when it is taken from the card they left. */
export const daysOfDeposit = (
  deps: { clock: Clock; payments: PaymentProvider },
  d: Deposit,
  keptCard: boolean,
): DepositPlan =>
  planDeposit({
    terms: d,
    arrival: d.arrivalDate,
    departure: d.departureDate,
    today: depositToday(deps, d),
    canHold: canHold(deps.payments),
    keptCard,
  });

/** A deposit as its guest sees it today. */
export interface DepositNow {
  id: string;
  /** `early`: they can leave it from `opensOn` on. */
  state: "early" | "open" | "closed" | "held" | "settling" | "returned" | "kept" | "part_kept";
  /** How it was left or, before that, how it would be today. */
  how: DepositHow;
  /** It is taken by itself from the card they left when they booked, on the day it opens. */
  byCard: boolean;
  amountMinor: number;
  currency: string;
  opensOn: string;
  returnOn: string;
  /** What was kept of it, and why. */
  keptMinor: number;
  reason: string | null;
}

/** The card a guest left is only blocked for what came with their booking, and only tried once. */
export const byKeptCard = (
  payments: PaymentProvider,
  d: Pick<Deposit, "state" | "createdBy" | "lastError">,
  cardKept: boolean,
): boolean =>
  cardKept &&
  d.state === "asked" &&
  d.createdBy === null &&
  d.lastError === null &&
  payments.chargeSaved !== undefined;

export function depositNow(
  deps: { clock: Clock; payments: PaymentProvider },
  d: Deposit,
  cardKept = false,
): DepositNow {
  const byCard = byKeptCard(deps.payments, d, cardKept);
  const days = daysOfDeposit(deps, d, byCard);
  const waited = (): DepositNow["state"] => {
    if (!d.comes || depositToday(deps, d) > d.departureDate) return "closed";
    return days.open ? "open" : "early";
  };
  const state = (): DepositNow["state"] => {
    if (d.state === "asked") return waited();
    if (d.state === "waived") return "closed";
    // the bank let go of it, so nothing was ever taken
    return d.state === "lapsed" ? "returned" : d.state;
  };
  return {
    id: d.id,
    state: state(),
    how: d.how ?? (takesPayments(deps.payments) ? days.how : "hand"),
    byCard,
    amountMinor: d.amountMinor,
    currency: d.currency,
    opensOn: days.opensOn,
    returnOn: d.returnOn,
    keptMinor: d.keptMinor,
    reason: d.reason,
  };
}
