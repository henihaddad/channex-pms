import {
  bookingBalance,
  stayBill,
  type BalanceInput,
  type BalanceState,
} from "../reservations/front-office.js";
import { LocalDate } from "../shared/local-date.js";
import { amountOf, atTheDoor, dueDay, type InstalmentTerms } from "./payment-plans.js";

/**
 * One part of the price and the day it is due, as agreed when the booking was made (spec 10
 * §10.4c). The booking keeps the terms, not the rule: a manager who changes a plan changes the
 * next booking, never one a guest has already accepted.
 */
export interface AgreedInstalment {
  id: string;
  name: string;
  /** Null on one written before terms were kept: its amount and its day stand as they are. */
  terms: InstalmentTerms | null;
  position: number;
  dueOn: string;
  amountMinor: number;
  state: "scheduled" | "paid" | "failed" | "cancelled";
}

const byPlace = (a: AgreedInstalment, b: AgreedInstalment): number =>
  a.position - b.position || a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id);
const byDay = (a: AgreedInstalment, b: AgreedInstalment): number =>
  a.dueOn.localeCompare(b.dueOn) || a.position - b.position || a.id.localeCompare(b.id);

/**
 * The same agreement after the stay has changed: other dates, another price, breakfast added.
 * What is paid stays as it was. The rest is worked out again from its own terms, so the last
 * instalment grows with an extra night and shrinks with a discount.
 */
export function replan(input: {
  agreed: readonly AgreedInstalment[];
  /** Everything the guest is charged for now: the room, extras, taxes, less discounts. */
  billMinor: number;
  currency: string;
  arrival: string;
  bookedOn: string;
}): AgreedInstalment[] {
  const bill = Math.max(0, input.billMinor);
  const live = input.agreed.filter((i) => i.state !== "cancelled").sort(byPlace);
  const settled = live.reduce((n, i) => n + (i.state === "paid" ? i.amountMinor : 0), 0);
  let left = Math.max(0, bill - settled);
  return live
    .map((i) => {
      if (i.state === "paid") return i;
      const amountMinor = i.terms
        ? amountOf(i.terms.amount, bill, left, input.currency)
        : Math.min(i.amountMinor, left);
      left -= amountMinor;
      return { ...i, amountMinor, dueOn: i.terms ? dueDay(i.terms, input) : i.dueOn };
    })
    .sort(byDay);
}

export interface PlanLine {
  id: string;
  name: string;
  dueOn: string;
  amountMinor: number;
  /** What of it is still to be paid. */
  openMinor: number;
  /** `late`: its day was before today. */
  state: "paid" | "late" | "due" | "later";
}

export interface Owed {
  /** To pay now: every instalment whose day has come and, from the day of arrival, all the rest. */
  nowMinor: number;
  /** The first day any of that was due; null when nothing is due, or no day was ever agreed. */
  since: string | null;
  /** Still to come, on days of its own. */
  laterMinor: number;
  /** The next day something falls due; null when nothing does. */
  nextOn: string | null;
  /** Paid on arrival: what the plan leaves for that day, and what it says nothing about. */
  onArrivalMinor: number;
  /** The payments with a day of their own. */
  lines: PlanLine[];
}

/**
 * What the guest has to pay, and when (spec 10 §10.4c). Money covers the instalments in the order
 * they fall due, however it came in: cash at the desk pays the deposit just as well as a card.
 * `nowMinor + laterMinor + onArrivalMinor` is always exactly `dueMinor`, so nothing the guest
 * reads, pays or is charged can differ from the balance the reservation shows.
 */
export function whatGuestOwes(input: {
  /** The balance to pay (`bookingBalance`), 0 when nothing is. */
  dueMinor: number;
  paidMinor: number;
  /** From `replan`. */
  plan: readonly AgreedInstalment[];
  /** A property-local date. */
  today: string;
  arrival: string;
  /** Nobody comes any more, or ever came: only a fee is owed, and it is owed now. */
  off: boolean;
}): Owed {
  let left = Math.max(0, input.dueMinor);
  let paid = Math.max(0, input.paidMinor);
  let nowMinor = 0;
  let laterMinor = 0;
  let since: string | null = null;
  let nextOn: string | null = null;
  let onArrivalMinor = 0;
  const lines: PlanLine[] = [];
  for (const i of input.off ? [] : [...input.plan].sort(byDay)) {
    const openMinor = Math.min(left, Math.max(0, i.amountMinor - paid));
    paid = Math.max(0, paid - i.amountMinor);
    if (atTheDoor(i.terms)) {
      onArrivalMinor += openMinor;
      left -= openMinor;
      continue;
    }
    left -= openMinor;
    const has = i.dueOn <= input.today;
    if (openMinor > 0 && has) {
      nowMinor += openMinor;
      since ??= i.dueOn;
    } else if (openMinor > 0) {
      laterMinor += openMinor;
      nextOn ??= i.dueOn;
    }
    if (i.amountMinor === 0) continue;
    lines.push({
      id: i.id,
      name: i.name,
      dueOn: i.dueOn,
      amountMinor: i.amountMinor,
      openMinor,
      state:
        openMinor === 0
          ? "paid"
          : i.dueOn < input.today
            ? "late"
            : i.dueOn === input.today
              ? "due"
              : "later",
    });
  }
  onArrivalMinor += left;
  if (onArrivalMinor > 0 && (input.off || input.arrival <= input.today)) {
    nowMinor += onArrivalMinor;
    onArrivalMinor = 0;
    if (!input.off && (since === null || input.arrival < since)) since = input.arrival;
  } else if (onArrivalMinor > 0 && (nextOn === null || input.arrival < nextOn)) {
    nextOn = input.arrival;
  }
  return { nowMinor, since, laterMinor, nextOn, onArrivalMinor, lines };
}

/** The money of one stay as it is stored. */
export interface StayMoneyFacts extends BalanceInput {
  /** No guest of any of its rooms came (spec 08 §8.10). */
  nobodyCame: boolean;
  currency: string;
  arrival: string;
  /** The property-local day it was booked. */
  bookedOn: string;
  agreed: readonly AgreedInstalment[];
}

export interface StayMoney {
  balance: BalanceState;
  billMinor: number;
  /** The agreement worked out for the bill as it is today. */
  plan: AgreedInstalment[];
  owed: Owed;
  /**
   * The part of what is due now that an instalment asks for. Only this is ever collected or asked
   * for by itself: what is paid on arrival is between the guest and whoever opens the door.
   */
  instalmentsMinor: number;
}

/** Everything a screen, a message, a charge or a report needs to know about what a stay owes. */
export function stayMoney(i: StayMoneyFacts, today: string): StayMoney {
  // a fee is a person's to collect: what was agreed on is over with the stay
  const off = i.status === "cancelled" || i.nobodyCame;
  const balance = bookingBalance(i);
  const billMinor = stayBill(i);
  const plan =
    off || i.paymentCollect === "ota"
      ? []
      : replan({
          agreed: i.agreed,
          billMinor,
          currency: i.currency,
          arrival: i.arrival,
          bookedOn: i.bookedOn,
        });
  const owed = whatGuestOwes({
    dueMinor: balance.kind === "due" ? balance.dueMinor : 0,
    paidMinor: i.paidMinor,
    plan,
    today,
    arrival: i.arrival,
    off,
  });
  return {
    balance,
    billMinor,
    plan,
    owed,
    instalmentsMinor: owed.lines.reduce((n, l) => n + (l.dueOn <= today ? l.openMinor : 0), 0),
  };
}

/** Days to wait after each ask before the next one: when it falls due, three days on, four days after that. */
const ASK_AGAIN = [3, 4] as const;

/**
 * The day to ask the guest next, or null when they have been asked often enough. Then it is a
 * person's turn, and Today says so.
 */
export function nextAskOn(i: {
  /** The day it fell due. */
  since: string;
  /** How often they were asked since the last money came in. */
  asks: number;
  lastAskOn: string | null;
}): string | null {
  if (i.asks === 0 || i.lastAskOn === null) return i.since;
  const wait = ASK_AGAIN[i.asks - 1];
  return wait === undefined ? null : LocalDate.parse(i.lastAskOn).plusDays(wait).toString();
}

/** Days to wait after each refused charge of a kept card: six tries in about two weeks. */
const TRY_AGAIN = [1, 2, 3, 4, 5] as const;

/** The day to try the kept card again, or null after the sixth refusal. */
export function nextChargeOn(i: {
  since: string;
  refusals: number;
  lastTryOn: string | null;
}): string | null {
  if (i.refusals === 0 || i.lastTryOn === null) return i.since;
  const wait = TRY_AGAIN[i.refusals - 1];
  return wait === undefined ? null : LocalDate.parse(i.lastTryOn).plusDays(wait).toString();
}

/** What has happened since money last came in, in property-local days. */
export interface CollectionHistory {
  /** How often the guest was asked. */
  asks: number;
  lastAskOn: string | null;
  /** Told that their card will be charged. */
  lastNoticeOn: string | null;
  /** Refused charges of the kept card. */
  refusals: number;
  lastTryOn: string | null;
  lastFailure: string | null;
}

/** The guest hears this many days before that their kept card will be charged. */
export const NOTICE_DAYS = 3;

export interface NextSteps {
  amountMinor: number;
  /** The kept card is charged on this day, or is overdue to be. */
  chargeOn: string | null;
  /** The guest is told of that charge on this day; null when they have been told, or never will be. */
  noticeOn: string | null;
  /** The guest is asked to pay, with a link, on this day. */
  askOn: string | null;
}

/**
 * What happens by itself next, and when (spec 10 §10.4d): the job that collects and the screen
 * that says so read the same answer. Null when nothing will ever be asked for; every day null
 * when it is a person's turn, because the guest was asked often enough or cannot be asked.
 */
export function nextSteps(
  m: Pick<StayMoney, "owed" | "instalmentsMinor">,
  h: CollectionHistory,
  can: {
    /** A card is kept, and the processor can charge it. */
    charge: boolean;
    /** Guests of this stay may be written to by themselves. */
    write: boolean;
  },
): NextSteps | null {
  const { lines } = m.owed;
  const since = lines.find((l) => l.state === "late" || l.state === "due")?.dueOn;
  if (m.instalmentsMinor > 0 && since !== undefined) {
    const chargeOn = can.charge
      ? nextChargeOn({ since, refusals: h.refusals, lastTryOn: h.lastTryOn })
      : null;
    // the card goes first; only once it has been refused is the guest asked for another way
    const ask = can.write && (!can.charge || h.refusals > 0);
    return {
      amountMinor: m.instalmentsMinor,
      chargeOn,
      noticeOn: null,
      askOn: ask ? nextAskOn({ since, asks: h.asks, lastAskOn: h.lastAskOn }) : null,
    };
  }
  const on = lines.find((l) => l.state === "later")?.dueOn;
  if (on === undefined) return null;
  const amountMinor = lines.reduce((n, l) => n + (l.dueOn === on ? l.openMinor : 0), 0);
  const noticeOn = LocalDate.parse(on).minusDays(NOTICE_DAYS).toString();
  const told = h.lastNoticeOn !== null && h.lastNoticeOn >= noticeOn;
  return {
    amountMinor,
    chargeOn: can.charge ? on : null,
    noticeOn: can.charge && can.write && !told ? noticeOn : null,
    askOn: !can.charge && can.write ? on : null,
  };
}
