import { LocalDate } from "../shared/local-date.js";
import { cardRefusal } from "./payment-port.js";

/**
 * What happens by itself with an amount a guest still pays, and when it is somebody's turn here
 * (spec 10 §10.4d). The job that charges and writes, the reservation, Today, the Financials page and
 * the assistant all read it from this one function, so that none of them promises what another does
 * not do.
 */

/**
 * Nobody wants a letter, or a message of their bank, at night: from nine until eight in the
 * evening, by the clock where the stay is.
 */
export const decentHour = (hour: number): boolean => hour >= 9 && hour < 20;

/** The guest hears so many days before that the card they left will be charged. */
export const TOLD_DAYS_BEFORE = 3;

/** Days from one letter to the next: on the day it is due, three days on, four days after that. */
const ASKED_AGAIN_AFTER = [3, 4] as const;
/** So often a guest is asked by itself. */
export const LETTERS = ASKED_AGAIN_AFTER.length + 1;

/** Days from one refusal of the card to the next try: six tries in about two weeks. */
const TRIED_AGAIN_AFTER = [1, 2, 3, 4, 5] as const;

/** Nobody expects a letter about what has been open for this long: a person decides. */
export const LONG_AGO_DAYS = 45;

/** One amount a guest is still to pay, and what was done about it so far. Days are the property's. */
export interface ToCollect {
  dueOn: string;
  amountMinor: number;
  /** Whoever books after the day of a letter has just read what it would say. */
  bookedOn: string;
  /** It may be taken from the card they left: there is one, and this processor can charge it. */
  card: boolean;
  /** They may be written to without anybody pressing a button, with a way to pay. */
  write: boolean;
  /** Refused charges of that card, the day of the last, and what the bank said. */
  tries: number;
  triedOn: string | null;
  refusal: string | null;
  /** Letters that asked for it, and the day of the last. */
  asks: number;
  askedOn: string | null;
  /** The charge they were told about: a stay may have become dearer, or moved, since. */
  told: Announced | null;
}

/** A charge as its guest was told of it. */
export interface Announced {
  dueOn: string;
  amountMinor: number;
}

/** Each is a day, today or later: what a day that has gone by has missed is made up for today. */
export interface NextSteps {
  /** The card they left is charged, or tried once more. */
  chargeOn: string | null;
  /** They hear about that charge. */
  tellOn: string | null;
  /** They are asked to pay, with a way to do so. */
  askOn: string | null;
  /** It is due, and nothing that still happens by itself is likely to bring it. */
  yours: boolean;
}

/** A bank that says no to these says no tomorrow as well: the guest has to pay another way. */
const saysNoForGood = (refusal: string): boolean =>
  ["expired", "details", "check"].includes(cardRefusal(refusal));

/** Whether a card is tried once more after so many refusals, the last of them for this reason. */
export const triedAgain = (tries: number, refusal: string): boolean =>
  tries <= TRIED_AGAIN_AFTER.length && !saysNoForGood(refusal);

/** So many days after the last time, or never again once the list is through. */
function again(last: string, waits: readonly number[], times: number): string | null {
  const days = waits[times - 1];
  return days === undefined ? null : LocalDate.parse(last).plusDays(days).toString();
}

/** What happens next with one amount. */
export function nextSteps(c: ToCollect, today: string): NextSteps {
  const due = c.dueOn <= today;
  if (c.dueOn < LocalDate.parse(today).minusDays(LONG_AGO_DAYS).toString())
    return { chargeOn: null, tellOn: null, askOn: null, yours: true };
  // what was tried or asked before the day it is due, by hand, does not count against it
  const tried = c.triedOn !== null && c.triedOn >= c.dueOn ? c.triedOn : null;
  const asked = c.askedOn !== null && c.askedOn >= c.dueOn ? c.askedOn : null;

  let chargeOn: string | null = null;
  if (c.card && !(c.tries > 0 && saysNoForGood(c.refusal ?? "")))
    chargeOn = tried === null ? c.dueOn : again(tried, TRIED_AGAIN_AFTER, c.tries);

  /** The card goes first, and the guest is asked for another way once it was refused. */
  const cardFirst = chargeOn !== null && tried === null;
  let askOn: string | null = null;
  if (c.write && !cardFirst)
    askOn = asked === null ? (tried ?? c.dueOn) : again(asked, ASKED_AGAIN_AFTER, c.asks);

  let tellOn: string | null = null;
  const heard = c.told?.dueOn === c.dueOn && c.told.amountMinor === c.amountMinor;
  if (c.write && cardFirst && !due && !heard) {
    const day = LocalDate.parse(c.dueOn).minusDays(TOLD_DAYS_BEFORE).toString();
    // another day or amount than the one they were told is worth a letter however late it is
    if (c.told !== null || day > c.bookedOn) tellOn = day;
  }

  const notBefore = (day: string | null) => (day !== null && day < today ? today : day);
  return {
    chargeOn: notBefore(chargeOn),
    tellOn: notBefore(tellOn),
    askOn: notBefore(askOn),
    // a card that was refused may still go through, but nobody should rely on it any more
    yours: due && askOn === null && !cardFirst,
  };
}
