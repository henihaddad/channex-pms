import { checkDeposit, type DepositTerms } from "../operations/deposit.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import { byText } from "../shared/sort.js";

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

/** One payment of a plan: when, and how much. This is what a booking keeps of the plan it was made under. */
export interface InstalmentTerms {
  trigger: PaymentTrigger;
  /** Days before arrival, or after it, depending on the trigger. Ignored for `confirmation`. */
  offsetDays: number;
  amount: PaymentAmount;
}

/**
 * How guests pay (spec 10 §10.4c): the payments that make up the price, and the damage deposit.
 * One plan applies to a booking, never two: what a guest owes is always one agreement.
 */
export interface PaymentPlan {
  id: string;
  /** For the people who work here; the guest reads the days and the amounts. */
  name: string;
  /** In the order they take their share. What they leave is paid on arrival. */
  parts: InstalmentTerms[];
  /**
   * Whoever books online gives a card and agrees that the later parts are taken from it on their
   * day. Without it, and wherever the card processor cannot keep a card, they get a link.
   */
  keepCard: boolean;
  deposit: DepositTerms | null;
  /**
   * What its fixed amounts and its deposit are in; null when it has only shares. 200 euros are not
   * 200 dinars, so a plan with amounts never applies to a stay in another currency.
   */
  currency: string | null;
  /** Empty means every listing. */
  propertyIds: string[];
  /** Empty means every channel whose guests pay the host; codes as `channelKey` gives them. */
  channels: string[];
  enabled: boolean;
  position: number;
}

/**
 * The channels whose guests can owe the host money. Airbnb takes the money itself and forbids
 * asking its guests for any, so no plan is ever offered for it.
 */
export const PAYING_CHANNELS = ["direct", "booking_com", "vrbo", "expedia", "other"] as const;

/**
 * How many listings really use each plan: one that others always come before is used by none, and
 * whoever wrote it should hear that.
 */
export function plansInUse(
  plans: readonly PaymentPlan[],
  listings: ReadonlyArray<{ id: string; currency: string }>,
): Map<string, number> {
  const out = new Map(plans.map((p) => [p.id, 0]));
  for (const { id: propertyId, currency } of listings) {
    const used = new Set(
      PAYING_CHANNELS.map((channel) => planFor(plans, { propertyId, channel, currency })?.id),
    );
    for (const id of used) if (id) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/**
 * The plan of a booking: one made for this listing before one for all of them, one that names the
 * channel before one that does not, then the order they stand in. Null when none covers it.
 */
export function planFor(
  plans: readonly PaymentPlan[],
  stay: { propertyId: string; channel: string; currency: string },
): PaymentPlan | null {
  return (
    plans
      .filter(
        (p) =>
          p.enabled &&
          (p.propertyIds.length === 0 || p.propertyIds.includes(stay.propertyId)) &&
          (p.channels.length === 0 || p.channels.includes(stay.channel)) &&
          (p.currency === null || p.currency === stay.currency),
      )
      .sort(
        (a, b) =>
          Number(a.propertyIds.length === 0) - Number(b.propertyIds.length === 0) ||
          Number(a.channels.length === 0) - Number(b.channels.length === 0) ||
          a.position - b.position ||
          a.id.localeCompare(b.id),
      )[0] ?? null
  );
}

export interface PaymentPlanInput {
  /** From `planFor`; null when no plan covers the booking. */
  plan: Pick<PaymentPlan, "id" | "name" | "parts"> | null;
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
  planId: string;
  name: string;
  /** Its place in the plan: the order in which the payments take their share, not when they are due. */
  position: number;
  dueOn: string;
  amountMinor: number;
  terms: InstalmentTerms;
}

/**
 * Paid on the day of arrival to whoever opens the door, or by the guest on their own page. Nobody is
 * charged or written to for it by itself: a host who wants that chooses a day before arrival.
 */
export const atTheDoor = (t: InstalmentTerms | null): boolean =>
  t !== null && t.trigger !== "confirmation" && t.offsetDays === 0;

/** The day an instalment falls due. */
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

/** What an instalment takes of the total, never more than what no other instalment has taken yet. */
export function amountOf(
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

/**
 * The instalments of a stay, in the order they fall due (spec 10 §10.4c). Percentages are taken of
 * the stay's total and never overshoot it: each payment is capped by what is left, and `remainder`
 * takes exactly that, so with one the instalments sum to the total and without one never exceed
 * it. One that takes nothing is left out.
 */
export function planPayments(input: PaymentPlanInput): Instalment[] {
  if (input.paymentCollect === "ota" || !input.plan) return [];
  const { id: planId, name, parts } = input.plan;
  const total = Math.max(0, input.totalMinor);
  const out: Instalment[] = [];
  let left = total;
  for (const [position, terms] of parts.entries()) {
    const amountMinor = amountOf(terms.amount, total, left, input.currency);
    if (amountMinor === 0) continue;
    left -= amountMinor;
    out.push({ planId, name, position, dueOn: dueDay(terms, input), amountMinor, terms });
  }
  return out.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.position - b.position);
}

/** What a plan leaves for the day of arrival: zero when it covers the stay. */
export function leftForArrival(input: PaymentPlanInput): number {
  const planned = planPayments(input).reduce((n, i) => n + i.amountMinor, 0);
  return Math.max(0, Math.max(0, input.totalMinor) - planned);
}

/**
 * What a quote asks for, day by day, as the guest reads it before booking: now, on each later day,
 * and when they arrive. Together it is always the whole price, whether a plan or the property's own
 * guarantee decides.
 */
export function paymentDays(
  q: {
    totalMinor: number;
    dueNowMinor: number;
    plan?: ReadonlyArray<Pick<Instalment, "dueOn" | "amountMinor" | "terms">>;
  },
  stay: { today: string },
): { nowMinor: number; later: Array<{ on: string; amountMinor: number }>; arrivalMinor: number } {
  const dated = (q.plan ?? []).filter((i) => !atTheDoor(i.terms));
  const nowMinor = q.plan?.length
    ? dated.reduce((n, i) => n + (i.dueOn <= stay.today ? i.amountMinor : 0), 0)
    : q.dueNowMinor;
  const days = new Map<string, number>();
  for (const i of dated)
    if (i.dueOn > stay.today) days.set(i.dueOn, (days.get(i.dueOn) ?? 0) + i.amountMinor);
  const later = [...days]
    .map(([on, amountMinor]) => ({ on, amountMinor }))
    .sort((a, b) => a.on.localeCompare(b.on));
  return {
    nowMinor,
    later,
    arrivalMinor: Math.max(
      0,
      q.totalMinor - nowMinor - later.reduce((n, d) => n + d.amountMinor, 0),
    ),
  };
}

/** Whether a plan speaks of money at all, and not only of shares of a price. */
export const hasAmounts = (p: Pick<PaymentPlan, "parts" | "deposit">): boolean =>
  p.deposit !== null || p.parts.some((x) => x.amount.kind === "fixed");

/** The most payments one plan may ask for: more than this no guest follows. */
export const MAX_PARTS = 6;

/** Whether a plan makes sense, before it is saved: what is asked for must be possible to pay. */
export function checkPlan(
  p: Pick<PaymentPlan, "name" | "parts" | "deposit">,
): Result<Pick<PaymentPlan, "name" | "parts" | "deposit">> {
  const no = (code: string, message: string) =>
    err(new DomainError(`payment_plan.${code}`, message));
  if (!p.name.trim()) return no("name", "give the plan a name");
  if (p.parts.length === 0 && !p.deposit) return no("empty", "a plan needs a payment or a deposit");
  if (p.parts.length > MAX_PARTS) return no("too_many", `at most ${String(MAX_PARTS)} payments`);
  let percent = 0;
  for (const [i, part] of p.parts.entries()) {
    if (!Number.isInteger(part.offsetDays) || part.offsetDays < 0 || part.offsetDays > 365)
      return no("days", "days are between 0 and 365");
    if (part.amount.kind === "remainder") {
      if (i < p.parts.length - 1) return no("remainder_last", "the rest comes last");
    } else if (part.amount.kind === "percent") {
      if (part.amount.percentBps <= 0) return no("amount", "every payment takes something");
      percent += part.amount.percentBps;
    } else if (part.amount.amountMinor <= 0) return no("amount", "every payment takes something");
  }
  if (percent > 10_000) return no("over_100", "the shares add up to more than 100 %");
  if (percent === 10_000 && p.parts.at(-1)?.amount.kind === "remainder")
    return no("nothing_left", "the payments before the last one take everything");
  const deposit = p.deposit ? checkDeposit(p.deposit) : null;
  if (deposit && !deposit.ok)
    return no(
      deposit.error.code === "deposit.days" ? "deposit_days" : "deposit",
      deposit.error.message,
    );
  return ok(p);
}

/** The plans most hosts use, ready to take over: each is a start, not a law. */
export const READY_PLANS: Record<
  "all_now" | "part_now" | "before_arrival" | "on_arrival",
  InstalmentTerms[]
> = {
  all_now: [{ trigger: "confirmation", offsetDays: 0, amount: { kind: "remainder" } }],
  part_now: [
    { trigger: "confirmation", offsetDays: 0, amount: { kind: "percent", percentBps: 3000 } },
    { trigger: "before_arrival", offsetDays: 30, amount: { kind: "remainder" } },
  ],
  before_arrival: [{ trigger: "before_arrival", offsetDays: 14, amount: { kind: "remainder" } }],
  on_arrival: [{ trigger: "before_arrival", offsetDays: 0, amount: { kind: "remainder" } }],
};

/** A payment rule as they were kept before plans: one payment, with a reach of its own. */
export interface PaymentRule extends InstalmentTerms {
  id: string;
  name: string;
  propertyIds: string[];
  /** Codes as the connection had them ("direct", "AirBNB", …). */
  channels: string[];
  enabled: boolean;
  position: number;
}

/**
 * Rules from before there were plans, read as plans: the ones with the same reach belong together.
 * Nothing is lost and nobody has to set anything up again.
 */
export function plansFromRules(
  rules: readonly PaymentRule[],
  codeOf: (channel: string) => string = (c) => c,
): PaymentPlan[] {
  const groups = new Map<string, PaymentPlan>();
  for (const r of [...rules].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))) {
    const channels = [...new Set(r.channels.map(codeOf))].sort(byText);
    const propertyIds = [...r.propertyIds].sort(byText);
    const key = JSON.stringify([propertyIds, channels, r.enabled]);
    const terms: InstalmentTerms = {
      trigger: r.trigger,
      offsetDays: r.offsetDays,
      amount: r.amount,
    };
    const plan = groups.get(key);
    if (plan) plan.parts.push(terms);
    else
      groups.set(key, {
        id: r.id,
        name: r.name,
        parts: [terms],
        keepCard: true,
        deposit: null,
        // nobody ever said which currency an old amount was in: it stays each listing's own
        currency: null,
        propertyIds,
        channels,
        enabled: r.enabled,
        position: r.position,
      });
  }
  // the rest can only come last
  const last = (t: InstalmentTerms) => Number(t.amount.kind === "remainder");
  return [...groups.values()].map((p) => ({
    ...p,
    parts: [...p.parts].sort((a, b) => last(a) - last(b)).slice(0, MAX_PARTS),
  }));
}
