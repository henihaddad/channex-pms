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
  /** What is still to be paid, when a part of the total was paid already. Left out: all of it. */
  openMinor?: number;
}

/** What was agreed when the stay was booked, so that an instalment can follow the bill later. */
export interface InstalmentTerms {
  trigger: PaymentTrigger;
  offsetDays: number;
  amount: PaymentAmount;
}

export interface Instalment {
  ruleId: string;
  name: string;
  dueOn: string;
  amountMinor: number;
  terms: InstalmentTerms;
}

const applies = (r: PaymentRule, propertyId: string, channel: string) =>
  r.enabled &&
  (r.propertyIds.length === 0 || r.propertyIds.includes(propertyId)) &&
  (r.channels.length === 0 || r.channels.includes(channel));

/** The day counted from the arrival, or null for one that does not depend on it. */
const dayByArrival = (
  r: Pick<InstalmentTerms, "trigger" | "offsetDays">,
  arrival: string,
): string | null => {
  if (r.trigger === "confirmation") return null;
  const day = LocalDate.parse(arrival);
  const days = Math.max(0, r.offsetDays);
  return (r.trigger === "before_arrival" ? day.minusDays(days) : day.plusDays(days)).toString();
};

const dueDate = (r: PaymentRule, input: PaymentPlanInput): string => {
  const when = dayByArrival(r, input.arrival);
  // a rule whose moment has already passed is due now, never in the past
  return when === null || when < input.bookedOn ? input.bookedOn : when;
};

/** What an instalment takes of a stay of `total`, when `left` of it has no instalment yet. */
const shareOf = (amount: PaymentAmount, total: number, left: number, currency: string): number => {
  const wanted =
    amount.kind === "fixed"
      ? amount.amountMinor
      : amount.kind === "percent"
        ? Money.of(total, currency).allocate([
            amount.percentBps,
            Math.max(0, 10_000 - amount.percentBps),
          ])[0]!.minor
        : left;
  return Math.max(0, Math.min(wanted, left));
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
  let left = Math.max(0, Math.min(total, input.openMinor ?? total));
  for (const r of rules) {
    if (left <= 0) break;
    const amountMinor = shareOf(r.amount, total, left, input.currency);
    if (amountMinor === 0) continue;
    left -= amountMinor;
    out.push({
      ruleId: r.id,
      name: r.name,
      dueOn: dueDate(r, input),
      amountMinor,
      terms: { trigger: r.trigger, offsetDays: r.offsetDays, amount: r.amount },
    });
  }
  return out.sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
}

/**
 * What the rules still ask for once a guest has booked on the booking site (spec 10 §10.4b). What
 * is paid at the checkout is decided by the listing's own guarantee, so the rules "at booking
 * confirmation" have had their turn there. The others take their share of the whole stay, out of
 * what was not paid yet, and one whose day has passed is due on the day of the booking.
 */
export function planAfterCheckout(input: PaymentPlanInput & { paidMinor: number }): Instalment[] {
  return planPayments({
    ...input,
    rules: input.rules.filter((r) => r.trigger !== "confirmation"),
    openMinor: Math.max(0, input.totalMinor - input.paidMinor),
  });
}

/** An instalment that was not collected yet. */
export interface WaitingInstalment {
  id: string;
  dueOn: string;
  terms: InstalmentTerms;
}

export interface BillNow {
  /** The whole bill: nights, extras, taxes and fees. */
  totalMinor: number;
  /** What the guest still owes of it. */
  openMinor: number;
  /** What came in since the plan was made without belonging to an instalment, a transfer say. */
  extraPaidMinor: number;
  currency: string;
  arrival: string;
  today: string;
}

/**
 * The instalments of a stay as its bill and its dates are today (spec 10 §10.4b). A longer stay
 * makes a share and the remainder larger, a later arrival moves the days that are counted from
 * it, and money that came in another way covers the earliest instalments first. Together they
 * never ask for more than is open, and with a remainder they ask for exactly that. Nothing is
 * left of an instalment that comes back with 0.
 */
export function replanInstalments(
  waiting: readonly WaitingInstalment[],
  bill: BillNow,
): Array<{ id: string; dueOn: string; amountMinor: number }> {
  const open = Math.max(0, bill.openMinor);
  let covered = Math.max(0, bill.extraPaidMinor);
  let left = open + covered;
  const amounts = new Map<string, number>();
  const list = waiting
    .map((i) => ({ ...i, dueOn: dueNowOn(i, bill) }))
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : a.id < b.id ? -1 : 1));
  // the remainder is what the others leave, whichever of them is due first
  const isRest = (i: WaitingInstalment) => i.terms.amount.kind === "remainder";
  for (const i of [...list.filter((x) => !isRest(x)), ...list.filter(isRest)]) {
    const share = shareOf(i.terms.amount, Math.max(0, bill.totalMinor), left, bill.currency);
    amounts.set(i.id, share);
    left -= share;
  }
  return list.map((i) => {
    const share = amounts.get(i.id) ?? 0;
    const paid = Math.min(share, covered);
    covered -= paid;
    return { id: i.id, dueOn: i.dueOn, amountMinor: share - paid };
  });
}

/** Its day follows the arrival; one that was due already stays due, and none is put in the past. */
function dueNowOn(i: WaitingInstalment, bill: BillNow): string {
  const day = dayByArrival(i.terms, bill.arrival);
  if (day === null || day === i.dueOn) return i.dueOn;
  if (day >= bill.today) return day;
  return i.dueOn < bill.today ? i.dueOn : bill.today;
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
