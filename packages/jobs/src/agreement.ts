import {
  channelKey,
  moneyTalk,
  rulesOf,
  soldHere,
  type Clock,
  type PaymentPlan,
  type PaymentRule,
  type StayTerms,
} from "@pms/core";
import {
  cameWith,
  DrizzleDepositRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  whomToAsk,
  type StayMoney,
  type Tx,
} from "@pms/db";
import { followPayments, NOTHING_AGREED, planOfStay, rulesOfStay } from "./booking-money.js";

/**
 * A guest of a channel who pays the host (spec 10 §10.4c): what they are held to besides the price is
 * the payment plan for that channel as it stands when their booking comes in. It is written down with
 * the booking, as the terms of a direct one are, so a plan that is changed later leaves them alone.
 */

/**
 * What of the plan in force holds for this guest. Where the channel takes the price itself only the
 * deposit is left to agree, and only when the plan names the channel: one for every channel speaks to
 * whoever pays the host.
 */
async function whatHolds(
  tx: Tx,
  orgId: string,
  stay: StayMoney,
): Promise<{ rules: PaymentRule[]; deposit: PaymentPlan["deposit"] }> {
  const plan = await planOfStay(tx, orgId, stay);
  if (!plan) return { rules: [], deposit: null };
  const paid =
    stay.paymentCollect === "ota" ||
    (await whomToAsk(tx, { bookingId: stay.bookingId }))?.virtualCard === true;
  const named = plan.channels.some((c) => c === channelKey(stay.otaName));
  return { rules: paid ? [] : rulesOf(plan), deposit: paid && !named ? null : plan.deposit };
}

/**
 * Hold a new booking of a channel to the plan. Nothing is agreed with somebody who booked before
 * their channel or their place was connected: they came along with it, and nobody told them about
 * our plan. False when nothing holds for them.
 */
export async function agreeWithPlan(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<boolean> {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = await terms.stay(bookingId);
  if (!stay || soldHere(stay.otaName) || stay.status === "cancelled") return false;
  if (await terms.get(bookingId, true)) return false;
  const { along, others } = await cameWith(tx, bookingId);
  if (along) {
    // with the first few of so many nobody could know it yet
    for (const id of others) await takeBack(tx, orgId, id);
    return false;
  }
  const { rules, deposit } = await whatHolds(tx, orgId, stay);
  if (rules.length === 0 && !deposit) return false;
  await terms.save(bookingId, {
    ...NOTHING_AGREED,
    rules,
    // where the channel does not say who takes the price, somebody here has to say it first
    askGuest: stay.paymentCollect !== null,
  });
  if (deposit)
    await new DrizzleDepositRepository(tx, orgId).ask({
      ...deposit,
      bookingId,
      currency: stay.currency,
      createdBy: null,
      createdAt: deps.clock.now().toString(),
    });
  return true;
}

/** Nobody has heard of what was agreed with this one either: it came minutes ago, by itself. */
async function takeBack(tx: Tx, orgId: string, bookingId: string): Promise<void> {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const terms = await repo.get(bookingId, true);
  if (!terms) return;
  if (terms.extras.length > 0) await repo.save(bookingId, { ...terms, rules: [], askGuest: false });
  else await repo.remove(bookingId);
  await new DrizzleDepositRepository(tx, orgId).takeBack(bookingId);
  await new DrizzlePaymentScheduleRepository(tx, orgId).follow(bookingId, "", []);
}

/** Whether the guest of a stay is written to when a payment is due, as somebody here decides it. */
export interface WhenDue {
  on: boolean;
  /** No payment was agreed with them yet: the plan in force holds for them once it is switched on. */
  agreed: boolean;
}

/** Null where there is nothing to write to them about, or nobody may. */
export async function asksWhenDue(
  tx: Tx,
  orgId: string,
  stay: StayMoney,
  terms: StayTerms | null,
): Promise<WhenDue | null> {
  if (stay.status === "cancelled" || moneyTalk(stay.otaName) === null) return null;
  if (soldHere(stay.otaName)) return terms && { on: terms.askGuest, agreed: true };
  const open = (await new DrizzlePaymentScheduleRepository(tx, orgId).list(stay.bookingId)).filter(
    (p) => p.state === "scheduled",
  );
  const deposit = await new DrizzleDepositRepository(tx, orgId).live(stay.bookingId);
  // without terms only what somebody here asked for by hand is written about
  const byHand = open.some((p) => p.kind === "request") || deposit?.state === "asked";
  const on = terms?.askGuest ?? byHand;
  if (byHand || open.length > 0 || (await rulesOfStay(tx, orgId, stay, terms)).length > 0)
    return { on, agreed: true };
  return (await whatHolds(tx, orgId, stay)).rules.length > 0 ? { on, agreed: false } : null;
}

/**
 * Somebody here decides it. A channel's guest no payment was agreed with is held to the plan in force
 * from now on: whoever switches it on has read that.
 */
export async function askWhenDue(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  ask: boolean,
): Promise<void> {
  const repo = new DrizzleTermsRepository(tx, orgId);
  const terms = await repo.get(bookingId, true);
  const stay = await repo.stay(bookingId);
  if (!stay || (!terms && soldHere(stay.otaName))) return;
  const held = [...(await rulesOfStay(tx, orgId, stay, terms))];
  const agrees = ask && held.length === 0 && !soldHere(stay.otaName);
  await repo.save(bookingId, {
    ...(terms ?? NOTHING_AGREED),
    rules: agrees ? (await whatHolds(tx, orgId, stay)).rules : held,
    askGuest: ask,
  });
  if (agrees) await followPayments(deps, tx, orgId, bookingId);
}
