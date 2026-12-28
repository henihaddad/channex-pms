import {
  LocalDate,
  planDeposit,
  providerCode,
  refundable,
  type BalanceState,
  type CollectionHistory,
  type DepositHow,
  type DepositState,
  type NextSteps,
  type Owed,
  type PaymentMethod,
  type PaymentProvider,
  type RefundablePayment,
} from "@pms/core";
import { DrizzlePaymentPlanRepository, type PaymentRow, type StayFacts, type Tx } from "@pms/db";
import { paymentsFor } from "../sample/sandbox.js";
import { outlook, type Outlook } from "./owing.js";
import { guestContact, moneyRepo, type GuestMoneyDeps } from "./shared.js";
import { mayAskForMoney } from "./write.js";

/** Money that came in from the guest, or went back to them. */
export interface MoneyMove {
  id: string;
  /** The day, on the property's calendar. */
  on: string;
  method: PaymentMethod;
  /** Negative for money given back. */
  amountMinor: number;
  /** `sending`: a refund on its way to the card. `refused`: the card processor said no to it. */
  state: "done" | "sending" | "refused";
  reason: string | null;
}

export interface DepositView {
  state: DepositState;
  amountMinor: number;
  how: DepositHow | null;
  /** How it would be taken today; null when it has been left, or cannot be left here. */
  willBe: "hold" | "charge" | null;
  opensOn: string;
  open: boolean;
  returnOn: string;
  keptMinor: number;
  damageMinor: number;
  reason: string | null;
  /** Why the last try to give it back failed. */
  problem: string | null;
}

/** What a guest sees of their money: what is due and when, what came in, their card, their deposit. */
export interface GuestMoneyView {
  stay: {
    place: string;
    reference: string;
    arrival: string;
    departure: string;
    /** Nobody comes any more: it was cancelled, or its guest never came. */
    off: boolean;
  };
  currency: string;
  today: string;
  balance: BalanceState;
  billMinor: number;
  /** What of the price is not charged here: the nights of guests who never came. */
  unusedMinor: number;
  paidMinor: number;
  owed: Owed;
  /** Somebody asked for all of it before its day, and no money has come in since. */
  askedEarly: { on: string } | null;
  moves: MoneyMove[];
  /** The card they let us keep for what is still to come. */
  card: {
    label: string;
    expiry: string | null;
    /** The bank said no when it was charged for what is due now. */
    refused: { on: string; reason: string } | null;
    /** What it is charged by itself for what is due now, and the day. */
    charge: { on: string; amountMinor: number } | null;
  } | null;
  deposit: DepositView | null;
  /** How a card is taken here; null when none can be. */
  online: { checkout: "fields" | "redirect"; canKeep: boolean } | null;
  /** The host's own words on other ways to pay: a bank transfer, cash on arrival. */
  howToPay: string | null;
}

/** The same for the people who work here, with what happens next and what they can do about it. */
export interface StaffMoneyView extends GuestMoneyView {
  bookingId: string;
  next: NextSteps | null;
  history: CollectionHistory;
  /** What can still be given back, by the card processor and by hand, and the payments it is from. */
  back: { cardMinor: number; handMinor: number; from: (RefundablePayment & { on: string })[] };
  /** Payments were agreed when it was booked; otherwise everything is due on arrival. */
  agreed: boolean;
  /** The plan that covers a stay like this one, for a stay without an agreement. */
  plan: { id: string; name: string } | null;
  /** A message with a link to pay can go out: allowed, somebody to write to, a page that takes it. */
  canAsk: boolean;
  /**
   * Why nobody is asked by itself: a channel that forbids it, no address, no card processor and no
   * words on how to pay, or a host who switched the reminders off. Null when they are asked.
   */
  quiet: "channel" | "no_address" | "no_way_to_pay" | "off" | null;
  /** A payment is under way: its answer has not come yet. */
  underWay: boolean;
}

const move = (p: PaymentRow, timeZone: string): MoneyMove | null => {
  const state =
    p.state === "captured" || p.state === "refunded"
      ? "done"
      : p.state === "refunding"
        ? "sending"
        : p.state === "failed" && p.amountMinor < 0
          ? "refused"
          : null;
  return (
    state && {
      id: p.id,
      on: LocalDate.at(p.receivedAt, timeZone).toString(),
      method: p.method,
      amountMinor: p.amountMinor,
      state,
      reason: p.reason ?? null,
    }
  );
};

async function depositView(
  tx: Tx,
  orgId: string,
  stay: StayFacts,
  provider: PaymentProvider,
): Promise<DepositView | null> {
  const d = await moneyRepo(tx, orgId).deposit(stay.bookingId);
  if (!d) return null;
  const plan = planDeposit({
    terms: d,
    arrival: stay.arrival,
    departure: stay.departure,
    today: stay.today,
    canHold: Boolean(provider.release),
  });
  return {
    state: d.state,
    amountMinor: d.amountMinor,
    how: d.how,
    willBe: d.state === "asked" && provider.kind !== "unconfigured" ? plan.how : null,
    opensOn: plan.opensOn,
    open: plan.open,
    returnOn: d.returnOn ?? plan.returnOn,
    keptMinor: d.keptMinor,
    damageMinor: d.damageMinor,
    reason: d.reason,
    problem: d.lastError,
  };
}

async function read(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<{
  view: GuestMoneyView;
  stay: StayFacts;
  payments: PaymentRow[];
  plans: DrizzlePaymentPlanRepository;
  ahead: Outlook;
} | null> {
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(bookingId, deps.clock.now().toString());
  if (!stay) return null;
  const provider = await paymentsFor(tx, orgId, deps.payments);
  const payments = await repo.payments(bookingId);
  const plans = new DrizzlePaymentPlanRepository(tx, orgId);
  const [ahead] = await outlook(deps, tx, orgId, [stay], { provider });
  const { money, card, history, next } = ahead!;
  const due = money.owed.nowMinor > 0;
  return {
    stay,
    payments,
    plans,
    ahead: ahead!,
    view: {
      stay: {
        place: stay.propertyTitle,
        reference: stay.reference,
        arrival: stay.arrival,
        departure: stay.departure,
        off: stay.status === "cancelled" || stay.nobodyCame,
      },
      currency: stay.currency,
      today: stay.today,
      balance: money.balance,
      billMinor: money.billMinor,
      unusedMinor: stay.paymentCollect === "ota" ? 0 : stay.unusedMinor,
      paidMinor: stay.paidMinor,
      owed: money.owed,
      askedEarly:
        !due && money.balance.kind === "due" && history.lastAskOn
          ? { on: history.lastAskOn }
          : null,
      moves: payments.map((p) => move(p, stay.timezone)).filter((m) => m !== null),
      card: card && {
        label: card.label,
        expiry: card.expiry,
        refused:
          due && history.refusals > 0 && history.lastTryOn
            ? { on: history.lastTryOn, reason: history.lastFailure ?? "" }
            : null,
        charge: due && next?.chargeOn ? { on: next.chargeOn, amountMinor: next.amountMinor } : null,
      },
      deposit: await depositView(tx, orgId, stay, provider),
      online:
        provider.kind === "unconfigured"
          ? null
          : { checkout: provider.checkout ?? "fields", canKeep: Boolean(provider.chargeKept) },
      howToPay: await plans.howToPay(),
    },
  };
}

export async function guestMoneyView(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<GuestMoneyView | null> {
  const r = await read(deps, tx, orgId, bookingId);
  if (!r) return null;
  // a refund the card processor refused is for us to put right, not for the guest to worry about
  return { ...r.view, moves: r.view.moves.filter((m) => m.state !== "refused") };
}

export async function staffMoneyView(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<StaffMoneyView | null> {
  const r = await read(deps, tx, orgId, bookingId);
  if (!r) return null;
  const { stay, payments, plans, ahead, view } = r;
  const repo = moneyRepo(tx, orgId);
  const mayAsk = mayAskForMoney(stay);
  const payable = view.online !== null || view.howToPay !== null;
  const reachable =
    providerCode(stay.otaName) !== "direct" ||
    (await guestContact(deps, tx, stay.guestId)).email !== null;
  const left = refundable(payments);
  const agreed = stay.agreed.some((i) => i.state !== "cancelled");
  const plan = agreed || !mayAsk ? null : await plans.for({ ...stay, channel: stay.otaName });
  return {
    ...view,
    bookingId,
    history: ahead.history,
    next: ahead.next,
    back: {
      cardMinor: left.reduce((n, p) => n + (p.toCard ? p.leftMinor : 0), 0),
      handMinor: left.reduce((n, p) => n + (p.toCard ? 0 : p.leftMinor), 0),
      from: left.map((p) => ({
        ...p,
        on: LocalDate.at(p.receivedAt, stay.timezone).toString(),
      })),
    },
    agreed,
    plan: plan && { id: plan.id, name: plan.name },
    canAsk: mayAsk && payable && reachable,
    quiet: !mayAsk
      ? "channel"
      : !payable
        ? "no_way_to_pay"
        : !reachable
          ? "no_address"
          : ahead.write
            ? null
            : "off",
    underWay: (await repo.openAttempts({ bookingId })).length > 0,
  };
}
