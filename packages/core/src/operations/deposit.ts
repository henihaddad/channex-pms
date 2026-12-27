import { LocalDate } from "../shared/local-date.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";

/**
 * A damage deposit (spec 08 §8.9b). It is the guest's money the whole time: it never counts as
 * paid for the stay, and only what the host keeps for damage becomes a payment.
 *
 * - `hold`: the card is blocked for the amount and nothing is taken. Lapses at the bank by itself.
 * - `charge`: taken and given back, for a stay longer than a bank keeps a hold.
 * - `cash`: in the hand of whoever opened the door.
 */
export type DepositHow = "hold" | "charge" | "cash";
export type DepositState =
  /** The guest has yet to leave it. */
  | "asked"
  | "held"
  /** Decided, and the card processor has yet to answer. */
  | "settling"
  | "returned"
  | "kept"
  | "part_kept"
  /** Staff decided this guest need not. */
  | "waived"
  /** The bank let the hold go before anybody settled it. */
  | "lapsed";

export interface DepositTerms {
  amountMinor: number;
  /** From this many days before arrival the guest can leave it. */
  opensDaysBefore: number;
  /** Given back by itself this many days after departure, unless somebody keeps some. */
  returnDaysAfter: number;
}

/**
 * The days we count on a bank to keep a hold. A card processor gives a week for most cards, less
 * for some, counted from the moment the guest leaves it, so there is a day in hand.
 */
export const HOLD_DAYS = 6;

/** The days a host starts from: time to look at the place, and a hold for a stay of three nights. */
export const DEPOSIT_DAYS = { opensDaysBefore: 2, returnDaysAfter: 1 } as const;

/**
 * The longest stay, in nights, whose deposit is only blocked on the card when the guest leaves it
 * on the first day they can. Longer ones are charged and given back; the host reads this while
 * choosing the days.
 */
export const longestHold = (t: Pick<DepositTerms, "opensDaysBefore" | "returnDaysAfter">): number =>
  Math.max(0, HOLD_DAYS - t.opensDaysBefore - t.returnDaysAfter);

/** Whether a deposit can be asked for like this, before it is saved anywhere. */
export function checkDeposit(t: DepositTerms): Result<DepositTerms> {
  if (!Number.isInteger(t.amountMinor) || t.amountMinor <= 0)
    return err(new DomainError("deposit.amount", "a deposit needs an amount"));
  const within = (days: number, most: number) =>
    Number.isInteger(days) && days >= 0 && days <= most;
  if (!within(t.opensDaysBefore, 365) || !within(t.returnDaysAfter, 60))
    return err(new DomainError("deposit.days", "the days of the deposit are out of range"));
  return ok(t);
}

export interface DepositPlan {
  how: "hold" | "charge";
  /** The first day the guest can leave it. */
  opensOn: string;
  open: boolean;
  /** The day it goes back by itself. */
  returnOn: string;
}

/**
 * How a deposit is taken, decided for the host: a hold when it lasts until the day it goes back,
 * counted from today or, before the guest can leave it, from the first day they can.
 */
export function planDeposit(i: {
  terms: Pick<DepositTerms, "opensDaysBefore" | "returnDaysAfter">;
  arrival: string;
  departure: string;
  today: string;
  /** The card processor can block an amount without taking it. */
  canHold: boolean;
}): DepositPlan {
  const today = LocalDate.parse(i.today);
  const returnOn = LocalDate.parse(i.departure).plusDays(Math.max(0, i.terms.returnDaysAfter));
  const opensOn = LocalDate.parse(i.arrival).minusDays(Math.max(0, i.terms.opensDaysBefore));
  const left = today.isBefore(opensOn) ? opensOn : today;
  return {
    how: i.canHold && left.daysUntil(returnOn) <= HOLD_DAYS ? "hold" : "charge",
    opensOn: opensOn.toString(),
    open: !today.isBefore(opensOn),
    returnOn: returnOn.toString(),
  };
}

export interface DepositSettlement {
  state: "returned" | "kept" | "part_kept";
  /** Kept for the damage: becomes a payment of the guest. */
  keptMinor: number;
  /** Goes back, or is never taken when the card was only held. */
  backMinor: number;
  /** What the damage costs, on the guest's bill. More than the deposit leaves a balance to pay. */
  damageMinor: number;
}

/**
 * Settle a held deposit once: give it all back, or keep what the damage cost and no more. A reason
 * is needed to keep anything, because the guest reads it.
 */
export function settleDeposit(
  deposit: { state: DepositState; amountMinor: number },
  damageMinor: number,
  reason: string,
): Result<DepositSettlement> {
  if (deposit.state !== "held")
    return err(new DomainError("deposit.state", `deposit is ${deposit.state}, not held`));
  if (!Number.isInteger(damageMinor) || damageMinor < 0)
    return err(new DomainError("deposit.amount", "the amount to keep cannot be negative"));
  if (damageMinor > 0 && !reason.trim())
    return err(new DomainError("deposit.reason", "a reason is required"));
  const keptMinor = Math.min(damageMinor, deposit.amountMinor);
  return ok({
    state: keptMinor === 0 ? "returned" : keptMinor < deposit.amountMinor ? "part_kept" : "kept",
    keptMinor,
    backMinor: deposit.amountMinor - keptMinor,
    damageMinor,
  });
}
