import { decentHour } from "../booking-engine/collecting.js";
import { LocalDate } from "../shared/local-date.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";

/**
 * A damage deposit (spec 08 §8.9b). It is the guest's money the whole time: it never counts as
 * paid for the stay, and only what the host keeps for damage becomes a payment.
 *
 * - `hold`: the card is blocked for the amount and nothing is taken. Lapses at the bank by itself.
 * - `charge`: taken and given back, for a stay longer than a bank keeps a hold.
 * - `hand`: with whoever opened the door: cash, a transfer, or their own card terminal.
 */
export type DepositHow = "hold" | "charge" | "hand";
export type DepositState =
  /** The guest has yet to leave it. */
  | "asked"
  | "held"
  /** Decided, and the card processor has yet to do its part. */
  | "settling"
  | "returned"
  | "kept"
  | "part_kept"
  /** Nobody waits for it: staff decided this guest need not, or nobody comes. */
  | "waived"
  /** The bank had let the hold go when somebody wanted to keep something of it. */
  | "lapsed";

export interface DepositTerms {
  amountMinor: number;
  /** From this many days before arrival the guest can leave it. */
  opensDaysBefore: number;
  /** Given back by itself this many days after departure, unless somebody keeps some. */
  returnDaysAfter: number;
}

/**
 * The days we count on a bank to keep a hold, from the day it is made. One that a guest makes lasts
 * a week, so there is a day in hand. On a card they left with us, blocked while they are not there,
 * Visa lets go after four days and eighteen hours.
 * docs: https://docs.stripe.com/payments/place-a-hold-on-a-payment-method
 */
export const HOLD_DAYS = { guest: 6, keptCard: 4 } as const;

/** The days a host starts from: time to look at the place, and a hold for a stay of three nights. */
export const DEPOSIT_DAYS = { opensDaysBefore: 2, returnDaysAfter: 1 } as const;

const holdDays = (keptCard: boolean): number => (keptCard ? HOLD_DAYS.keptCard : HOLD_DAYS.guest);

/** The last day we count on the bank to keep an amount that was blocked on this day. */
export const holdsUntil = (on: string, keptCard: boolean): string =>
  LocalDate.parse(on).plusDays(holdDays(keptCard)).toString();

/**
 * The longest stay, in nights, whose deposit is only blocked on the card. Longer ones are charged
 * and given back; the host reads this while choosing the days. Guests leave it on the first day they
 * can; on a card they left with us it is blocked as late as the day they arrive.
 */
export const longestHold = (
  t: Pick<DepositTerms, "opensDaysBefore" | "returnDaysAfter">,
  keptCard: boolean,
): number =>
  Math.max(0, holdDays(keptCard) - (keptCard ? 0 : t.opensDaysBefore) - t.returnDaysAfter);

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

/** What the card processor is asked for when a deposit is left. */
export interface DepositTaken {
  how: "hold" | "charge";
  /** The last day the bank keeps it, for a hold. */
  holdsUntil: string | null;
}

/**
 * How a deposit left on this day is taken: blocked when that lasts until the day it goes back,
 * else charged and given back. Nobody at the host has to know how long a bank keeps a hold.
 */
export function takeDeposit(i: {
  on: string;
  returnOn: string;
  /** The card processor can block an amount without taking it. */
  canHold: boolean;
  /** It is taken from a card the guest left with us, and nobody waits for them. */
  keptCard: boolean;
}): DepositTaken {
  const until = holdsUntil(i.on, i.keptCard);
  return i.canHold && i.returnOn <= until
    ? { how: "hold", holdsUntil: until }
    : { how: "charge", holdsUntil: null };
}

export interface DepositPlan extends DepositTaken {
  /** The first day the guest can leave it, or the day it is taken from the card they left. */
  opensOn: string;
  open: boolean;
  /** The day it goes back by itself. */
  returnOn: string;
}

/**
 * The days of a deposit, decided for the host. It is reckoned from today or, before the guest can
 * leave it, from the first day they can. A card they left with us can wait: it is blocked as late
 * as it takes for the hold to last, on the day they arrive at the latest.
 */
export function planDeposit(i: {
  terms: Pick<DepositTerms, "opensDaysBefore" | "returnDaysAfter">;
  arrival: string;
  departure: string;
  today: string;
  canHold: boolean;
  keptCard: boolean;
}): DepositPlan {
  const today = LocalDate.parse(i.today);
  const arrival = LocalDate.parse(i.arrival);
  const returnOn = LocalDate.parse(i.departure).plusDays(Math.max(0, i.terms.returnDaysAfter));
  const first = arrival.minusDays(Math.max(0, i.terms.opensDaysBefore));
  const lasting = returnOn.minusDays(holdDays(i.keptCard));
  const waits = i.canHold && i.keptCard && first.isBefore(lasting) && !arrival.isBefore(lasting);
  const opensOn = waits ? lasting : first;
  const open = !today.isBefore(opensOn);
  return {
    ...takeDeposit({
      ...i,
      on: (open ? today : opensOn).toString(),
      returnOn: returnOn.toString(),
    }),
    opensOn: opensOn.toString(),
    open,
    returnOn: returnOn.toString(),
  };
}

/** What is done by itself about a deposit that nobody has left yet. */
export type DepositTurn = "card" | "ask" | "remind";

/**
 * Whose turn it is: the card the guest left is tried once; without one, or once their bank has
 * refused, they get the link on the first day they can use it and once more the day before they
 * arrive. Nobody hears from us, or from their bank, at night (`decentHour`), except whoever has
 * only just booked. Null when there is nothing to do now.
 */
export function depositTurn(i: {
  plan: Pick<DepositPlan, "open">;
  arrival: string;
  today: string;
  /** The hour of the day at the place. */
  hour: number;
  /** There is a card that has not been tried yet. */
  card: boolean;
  /** This guest may be written to without anybody pressing a button. */
  write: boolean;
  asks: number;
  /** The day they were last written to about it. */
  askedOn: string | null;
  /** They booked less than a day ago. */
  justBooked: boolean;
}): DepositTurn | null {
  if (!i.plan.open || i.arrival < i.today) return null;
  if (!i.justBooked && !decentHour(i.hour)) return null;
  if (i.card) return "card";
  if (!i.write) return null;
  if (i.asks === 0) return "ask";
  const eve = LocalDate.parse(i.arrival).minusDays(1).toString();
  return i.asks === 1 && i.today >= eve && i.askedOn !== i.today ? "remind" : null;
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
