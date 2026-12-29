import { checkDeposit, type DepositTerms } from "../operations/deposit.js";
import type { ChannelKey } from "../pricing/defaults.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import type { InstalmentTerms, PaymentRule } from "./payment-rules.js";

/** One payment of a plan. Its id stays the same while the plan is edited. */
export interface PlanPart extends InstalmentTerms {
  id: string;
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
  parts: PlanPart[];
  /**
   * Whoever books online gives a card and agrees that the later parts are taken from it on their
   * day; where the rest is paid at the door it stands as the guarantee. Without it, and wherever the
   * card processor cannot keep a card, they get a link.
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
export const PAYING_CHANNELS = [
  "direct",
  "booking_com",
  "vrbo",
  "expedia",
  "other",
] as const satisfies readonly ChannelKey[];

/** What a plan has to cover: a booking, or a place on one of its channels. */
export interface PlannedStay {
  propertyId: string;
  channel: ChannelKey;
  currency: string;
}

/**
 * The plan of a booking: one made for this listing before one for all of them, one that names the
 * channel before one that does not, then the order they stand in. Null when none covers it, and
 * always for Airbnb.
 */
export function planFor(plans: readonly PaymentPlan[], stay: PlannedStay): PaymentPlan | null {
  if (stay.channel === "airbnb") return null;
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

/** What a booking made under this plan is held to; nothing where no plan covers it. */
export const rulesOf = (plan: Pick<PaymentPlan, "name" | "parts"> | null): PaymentRule[] =>
  (plan?.parts ?? []).map((p) => ({ ...p, name: plan!.name }));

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

/** Whether a plan speaks of money at all, and not only of shares of a price. */
export const hasAmounts = (p: {
  parts: ReadonlyArray<Pick<InstalmentTerms, "amount">>;
  deposit: DepositTerms | null;
}): boolean => p.deposit !== null || p.parts.some((x) => x.amount.kind === "fixed");

/** The most payments one plan may ask for: more than this no guest follows. */
export const MAX_PARTS = 6;

/** What `checkPlan` looks at: a plan as it is typed, before its parts have ids. */
export interface PlanDraftTerms {
  name: string;
  parts: readonly InstalmentTerms[];
  deposit: DepositTerms | null;
}

/** Whether a plan makes sense, before it is saved: what is asked for must be possible to pay. */
export function checkPlan(p: PlanDraftTerms): Result<PlanDraftTerms> {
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
