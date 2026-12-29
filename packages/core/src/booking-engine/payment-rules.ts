import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";

/**
 * When a payment falls due (spec 10 §10.4c). `confirmation` is the day of booking; the other two
 * are relative to the stay, so a booking made after that day has passed owes it at once.
 */
export type PaymentTrigger = "confirmation" | "before_arrival" | "after_arrival";

/** How much of the stay it takes. */
export type PaymentAmount =
  | { kind: "percent"; percentBps: number }
  | { kind: "fixed"; amountMinor: number }
  /** Whatever the payments before it have left. */
  | { kind: "remainder" };

/** One payment: when, and how much. */
export interface InstalmentTerms {
  trigger: PaymentTrigger;
  /** Days before arrival, or after it, depending on the trigger. Ignored for `confirmation`. */
  offsetDays: number;
  amount: PaymentAmount;
}

/**
 * One payment a booking is held to: a part of the plan that covered it the day it was made
 * (`rulesOf`). The booking keeps the terms, not the plan: a host who changes a plan changes the
 * next booking, never one a guest has already accepted.
 */
export interface PaymentRule extends InstalmentTerms {
  /** The part's own, so an instalment that is still open is found again when the stay changes. */
  id: string;
  /** The plan's. */
  name: string;
}

export interface PaymentPlanInput {
  /** In the order they take their share. */
  rules: readonly PaymentRule[];
  totalMinor: number;
  currency: string;
  /** First night of the stay. */
  arrival: string;
  /** The day the booking was confirmed. */
  bookedOn: string;
  /** Channex `payment_collect`: when the guest already paid the OTA there is nothing to schedule. */
  paymentCollect?: "property" | "ota" | null;
}

export interface Instalment {
  ruleId: string;
  name: string;
  dueOn: string;
  amountMinor: number;
}

/**
 * Paid on the day of arrival to whoever opens the door. Nobody is charged or written to for it by
 * itself: a host who wants that chooses a day before arrival.
 */
export const atTheDoor = (t: Pick<InstalmentTerms, "trigger" | "offsetDays">): boolean =>
  t.trigger !== "confirmation" && t.offsetDays <= 0;

/** The day a payment falls due. */
export function dueDay(
  t: Pick<InstalmentTerms, "trigger" | "offsetDays">,
  stay: { arrival: string; bookedOn: string },
): string {
  if (t.trigger === "confirmation") return stay.bookedOn;
  const arrival = LocalDate.parse(stay.arrival);
  const when =
    t.trigger === "before_arrival"
      ? arrival.minusDays(Math.max(0, t.offsetDays))
      : arrival.plusDays(Math.max(0, t.offsetDays));
  // a day that has already passed is today, never in the past
  return when.isBefore(LocalDate.parse(stay.bookedOn)) ? stay.bookedOn : when.toString();
}

/** What a payment takes of the total, never more than what no other payment has taken yet. */
function amountOf(
  amount: PaymentAmount,
  totalMinor: number,
  leftMinor: number,
  currency: string,
): number {
  const wanted =
    amount.kind === "fixed"
      ? amount.amountMinor
      : amount.kind === "percent"
        ? Money.of(totalMinor, currency).allocate([
            amount.percentBps,
            Math.max(0, 10_000 - amount.percentBps),
          ])[0]!.minor
        : leftMinor;
  return Math.max(0, Math.min(wanted, leftMinor));
}

/** A share of the stay with the day it falls on, those paid at the door among them. */
type Share = Instalment & { door: boolean };

/**
 * What every payment takes, in the order they fall due. Percentages are taken of the stay's total
 * and never overshoot it: each payment is capped by what is left, and `remainder` takes exactly
 * that. One that takes nothing is left out.
 */
function shares(input: PaymentPlanInput): Share[] {
  if (input.paymentCollect === "ota") return [];
  const total = Math.max(0, input.totalMinor);
  const out: Share[] = [];
  let left = total;
  for (const r of input.rules) {
    const amountMinor = amountOf(r.amount, total, left, input.currency);
    if (amountMinor === 0) continue;
    left -= amountMinor;
    out.push({
      ruleId: r.id,
      name: r.name,
      dueOn: dueDay(r, input),
      amountMinor,
      door: atTheDoor(r),
    });
  }
  return out.sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
}

const instalment = ({ ruleId, name, dueOn, amountMinor }: Share): Instalment => ({
  ruleId,
  name,
  dueOn,
  amountMinor,
});

/**
 * The instalments a booking owes, in due order (spec 10 §10.4c): what is charged or asked for by
 * itself. They never exceed the total. What is paid at the door takes its share and is no
 * instalment: it is part of what the instalments leave for the day of arrival.
 */
export const planPayments = (input: PaymentPlanInput): Instalment[] =>
  shares(input)
    .filter((s) => !s.door)
    .map(instalment);

/** A plan with an amount already covered taken off it, from the earliest instalment on. */
export function reducePlan<T extends Instalment>(plan: readonly T[], coveredMinor: number): T[] {
  let covered = Math.max(0, coveredMinor);
  const out: T[] = [];
  for (const i of plan) {
    const taken = Math.min(covered, i.amountMinor);
    covered -= taken;
    if (i.amountMinor > taken) out.push({ ...i, amountMinor: i.amountMinor - taken });
  }
  return out;
}

export interface FollowPlanInput extends PaymentPlanInput {
  /** The property's day: an instalment whose moment has passed is due today. */
  today: string;
  /** Money in hand for the booking: taken, less what went back. */
  receivedMinor: number;
  /** Amounts asked for by hand that are still open: they count as spoken for. */
  requestedMinor: number;
  /** The rules' instalments the guest is still asked for, and since when. */
  open: ReadonlyArray<{ ruleId: string | null; dueOn: string }>;
  /** Whether the booking had a plan before this one. */
  planned: boolean;
}

/**
 * The instalments still to come for a booking that has moved on (spec 10 §10.4b): the rules
 * read again on what the stay costs now, less what was received or asked for in the meantime.
 * A cheaper stay asks for less, a dearer one for more, and a guest who paid cash at the desk
 * is not charged the same money again a week later.
 *
 * What a settled instalment lacks on the new price is asked for with the next payment, the one at
 * the door included: a guest who adds a night after paying the deposit pays it with the balance,
 * not eight euros today. One that is still open and late stays due since the day it was.
 */
export function followPlan(input: FollowPlanInput): Instalment[] {
  const spokenFor = Math.max(0, input.receivedMinor) + Math.max(0, input.requestedMinor);
  const begun = input.planned || input.receivedMinor > 0;
  const left = reducePlan(shares(input), spokenFor);
  const out: Instalment[] = [];
  let carried = 0;
  left.forEach((i, n) => {
    if (i.door) {
      carried = 0;
      return;
    }
    const open = input.open.find((o) => o.ruleId === i.ruleId);
    const settled = begun && !open && i.dueOn <= input.today;
    if (settled && n < left.length - 1) {
      carried += i.amountMinor;
      return;
    }
    const dueOn =
      i.dueOn >= input.today
        ? i.dueOn
        : open && open.dueOn < input.today
          ? open.dueOn
          : input.today;
    out.push({ ...instalment(i), dueOn, amountMinor: i.amountMinor + carried });
    carried = 0;
  });
  return out;
}
