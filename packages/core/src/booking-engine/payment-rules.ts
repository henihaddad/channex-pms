import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";

/**
 * When an instalment falls due (spec 10 §10.4). `confirmation` is charged as soon
 * as the booking is confirmed; the other two are relative to the stay, so a
 * booking made after the moment has passed is due immediately.
 */
export type PaymentTrigger = "confirmation" | "before_arrival" | "after_arrival";

/** How much this rule takes: a share of the stay's total, or a fixed amount. */
export type PaymentAmount =
  | { kind: "percent"; percentBps: number }
  | { kind: "fixed"; amountMinor: number }
  | { kind: "remainder" };

export interface PaymentRule {
  id: string;
  name: string;
  trigger: PaymentTrigger;
  /** Days before arrival, or after it, depending on the trigger. Ignored for `confirmation`. */
  offsetDays: number;
  amount: PaymentAmount;
  /** Empty means every property. */
  propertyIds: string[];
  /** Empty means every channel; codes as stored on the connection ("direct", "AirBNB", …). */
  channels: string[];
  enabled: boolean;
  /** Rules apply in this order; the remainder rule should come last. */
  position: number;
}

export interface PaymentPlanInput {
  rules: readonly PaymentRule[];
  totalMinor: number;
  currency: string;
  propertyId: string;
  channel: string;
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

const applies = (r: PaymentRule, propertyId: string, channel: string) =>
  r.enabled &&
  (r.propertyIds.length === 0 || r.propertyIds.includes(propertyId)) &&
  (r.channels.length === 0 || r.channels.includes(channel));

const dueDate = (r: PaymentRule, input: PaymentPlanInput): string => {
  if (r.trigger === "confirmation") return input.bookedOn;
  const arrival = LocalDate.parse(input.arrival);
  const when =
    r.trigger === "before_arrival"
      ? arrival.minusDays(Math.max(0, r.offsetDays))
      : arrival.plusDays(Math.max(0, r.offsetDays));
  // a rule whose moment has already passed is due now, never in the past
  return when.isBefore(LocalDate.parse(input.bookedOn)) ? input.bookedOn : when.toString();
};

/**
 * The instalments a booking owes, in due order (spec 10 §10.4). Percentages are
 * taken of the stay's total and never overshoot it: each rule is capped by what
 * is still unallocated, and a `remainder` rule takes exactly what is left, so the
 * instalments always sum to the total when one exists and never exceed it
 * otherwise. Zero-amount instalments are dropped.
 */
export function planPayments(input: PaymentPlanInput): Instalment[] {
  if (input.paymentCollect === "ota") return [];
  const total = Math.max(0, input.totalMinor);
  const rules = [...input.rules]
    .filter((r) => applies(r, input.propertyId, input.channel))
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const out: Instalment[] = [];
  let left = total;
  for (const r of rules) {
    if (left <= 0) break;
    const wanted =
      r.amount.kind === "fixed"
        ? r.amount.amountMinor
        : r.amount.kind === "percent"
          ? Money.of(total, input.currency).allocate([
              r.amount.percentBps,
              Math.max(0, 10_000 - r.amount.percentBps),
            ])[0]!.minor
          : left;
    const amountMinor = Math.max(0, Math.min(wanted, left));
    if (amountMinor === 0) continue;
    left -= amountMinor;
    out.push({ ruleId: r.id, name: r.name, dueOn: dueDate(r, input), amountMinor });
  }
  return out.sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
}

/** A plan with an amount already covered taken off it, from the earliest instalment on. */
export function reducePlan(plan: readonly Instalment[], coveredMinor: number): Instalment[] {
  let covered = Math.max(0, coveredMinor);
  const out: Instalment[] = [];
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
 * What a settled instalment lacks on the new price is asked for with the next one: a guest who
 * adds a night after paying the deposit pays it with the balance, not eight euros today. One
 * that is still open and late stays due since the day it was.
 */
export function followPlan(input: FollowPlanInput): Instalment[] {
  const spokenFor = Math.max(0, input.receivedMinor) + Math.max(0, input.requestedMinor);
  const begun = input.planned || input.receivedMinor > 0;
  const left = reducePlan(planPayments(input), spokenFor);
  const out: Instalment[] = [];
  let carried = 0;
  left.forEach((i, n) => {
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
    out.push({ ...i, dueOn, amountMinor: i.amountMinor + carried });
    carried = 0;
  });
  return out;
}

/** What a plan leaves uncollected: zero when the rules cover the stay. */
export function uncoveredMinor(input: PaymentPlanInput): number {
  const planned = planPayments(input).reduce((n, i) => n + i.amountMinor, 0);
  return Math.max(0, Math.max(0, input.totalMinor) - planned);
}

/** The catalogue a new organisation starts with: everything at confirmation. */
export function defaultPaymentRules(idOf: (n: number) => string): PaymentRule[] {
  return [
    {
      id: idOf(0),
      name: "Collect 100% at booking confirmation",
      trigger: "confirmation",
      offsetDays: 0,
      amount: { kind: "remainder" },
      propertyIds: [],
      channels: ["direct"],
      enabled: true,
      position: 0,
    },
  ];
}
