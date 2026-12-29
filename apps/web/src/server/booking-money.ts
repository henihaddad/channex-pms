import {
  bookingBalance,
  cardName,
  moneyMoves,
  moneyTalk,
  owedMinor,
  refundRefusal,
  soldHere,
  stayCharges,
  unplannedMinor,
  type BalanceState,
  type MoneyMove,
  type MoneyTalk,
  type PaymentMethod,
  type PaymentRule,
  type RefundRefusal,
  type StayDiscount,
} from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzlePaymentAttemptRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  moneyStuck,
  type FolioView,
  type MoneyStuck,
  type ReservationDetail,
} from "@pms/db";
import {
  askingAt,
  asksWhenDue,
  askWhenDue as decideWhenDue,
  cancelFeeNow,
  depositView,
  followPayments,
  moneyByHand,
  moneyToGiveBack,
  noShowCost,
  outlook,
  paymentLink,
  requestPayment,
  rulesOfStay,
  type CancelCost,
  type DepositView,
  type NoShowCost,
  type Outlook,
  type ToGiveBack,
  type WhenDue,
} from "@pms/jobs";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * Everything about one booking's money (spec 08 §8.2, §8.9): what it costs and why, what was
 * paid, what is still to come, and what this person may do about it. The page only words it.
 */
export interface BookingMoney {
  currency: string;
  /** The property's day, and the clock it comes from. */
  today: string;
  timezone: string;
  /** Sold here: the price is ours to explain. A channel's booking keeps the channel's figures. */
  direct: boolean;
  /** The nights with any discount already off; for a cancelled stay only those already charged. */
  nightsMinor: number;
  discount: StayDiscount | null;
  /** Everything beside the nights, in the order it was charged. */
  lines: BillLine[];
  vat: { minor: number; included: boolean } | null;
  costMinor: number;
  balance: BalanceState;
  moves: MoneyMove[];
  /** What happens by itself with each amount that is still to come, or why it is our turn. */
  next: Record<string, Pick<Outlook, "next" | "ours" | "quiet">>;
  /** Owed, and in no plan. */
  unplannedMinor: number;
  /** The guest left a card for what is still to come, and what they know it by. */
  card: { name: string | null } | null;
  /** Amounts, or the deposit, somebody has begun to pay, and since when: nobody has heard the end yet. */
  underWay: Record<string, string>;
  /** A payment processor is connected, so a card can be charged. */
  online: boolean;
  /**
   * This guest can be asked for money: there is a way to pay, a link or the host's own words (spec 10
   * §10.4c), and their channel lets a host ask.
   */
  asks: boolean;
  /** Where they read it; or why nowhere: there is no address yet, or their channel allows it to nobody. */
  reach: MoneyTalk | "no_address" | "airbnb";
  /** Whether they hear when an amount falls due; null where that never happens by itself. */
  whenDue: WhenDue | null;
  /** The payments the booking is held to, which its instalments come from. */
  rules: PaymentRule[];
  /** The damage deposit, which is no part of what the stay costs. */
  deposit: DepositView | null;
  /** This guest can be asked for one: the stay is on, and its channel allows it. */
  mayAskDeposit: boolean;
  /** What did not reach the guest's card, and somebody has to see to (PAY-9). */
  stuck: Stuck[];
  /** The bills, for a booking split between several payers. */
  bills: Array<{ id: string; label: string }>;
  cancel: CancelCost | null;
  /** By room. */
  noShow: Record<string, NoShowCost>;
  can: MoneyRights;
}
/** Money that did not reach a guest's card: a refund, the deposit, a payment there was no use for. */
export type Stuck = Omit<MoneyStuck, "why"> & { why: RefundRefusal };
export interface BillLine {
  id: string;
  kind: string;
  description: string;
  amountMinor: number;
  /** Somebody typed it, and it is on no invoice yet: it can be taken off again. */
  removable: boolean;
}
export interface MoneyRights {
  /** Put something on the bill. */
  charge: boolean;
  /** Take it off, write down a payment, ask the guest for one. */
  bill: boolean;
  /** Charge the card the guest left. */
  take: boolean;
  giveBack: boolean;
}

export async function bookingMoney(
  ctx: ActorCtx,
  d: ReservationDetail,
  folios: readonly FolioView[],
): Promise<BookingMoney> {
  const c = await container();
  const terms = new DrizzleTermsRepository(ctx.tx, ctx.orgId);
  const schedule = new DrizzlePaymentScheduleRepository(ctx.tx, ctx.orgId);
  const stay = (await terms.stay(d.id))!;
  const sold = await terms.get(d.id);
  const direct = soldHere(d.otaName);
  const live = d.status !== "cancelled";
  const today = c.clock.today(d.timezone).toString();
  const payments = folios.flatMap((f) => f.payments);
  const { deposit, mayAsk, kept } = await depositView(c, ctx.tx, ctx.orgId, stay);
  const moves = moneyMoves(payments, await schedule.list(d.id), today, new Set(kept));
  const owed = {
    status: d.status,
    paymentCollect: d.paymentCollect,
    totalMinor: stay.nightsMinor,
    roomChargesMinor: stay.roomChargesMinor,
    otherChargesMinor: stay.otherChargesMinor,
  };
  const costMinor = owedMinor(owed);
  const noShow: Record<string, NoShowCost> = {};
  if (live)
    for (const r of d.rooms) {
      const cost =
        r.stayState === "expected" && d.arrivalDate <= today
          ? await noShowCost(ctx.tx, ctx.orgId, d, r.id)
          : null;
      if (cost) noShow[r.id] = cost;
    }
  const can = await rightsOf(ctx);
  const asking = await askingAt(c, ctx.tx, ctx.orgId);
  const card = await schedule.savedCard(d.id);
  const begun = await new DrizzlePaymentAttemptRepository(ctx.tx, ctx.orgId).underWay(d.id);
  const open = live ? await outlook(c, ctx.tx, ctx.orgId, { bookingIds: [d.id] }) : [];
  const talk = moneyTalk(d.otaName);
  const charges =
    sold && live
      ? stayCharges({
          currency: d.currency,
          nightsMinor: stay.nightsMinor,
          nights: stay.nights,
          party: { adults: stay.adults, children: stay.children, pets: sold.pets },
          fees: sold.fees,
          waived: sold.waived,
          extras: sold.extras,
          taxes: sold.taxes,
        })
      : null;
  return {
    currency: d.currency,
    today,
    timezone: d.timezone,
    direct,
    nightsMinor: live ? stay.nightsMinor : stay.roomChargesMinor,
    discount: live ? (sold?.discount ?? null) : null,
    lines: folios.flatMap((f) =>
      f.lines
        .filter((l) => l.kind !== "room")
        .map((l) => ({
          id: l.id,
          kind: l.kind,
          description: l.description,
          amountMinor: l.amountMinor,
          removable: !l.postingKey && !l.invoiceId,
        })),
    ),
    vat: charges ? { minor: charges.vatMinor, included: charges.vatIncluded } : null,
    costMinor,
    balance: bookingBalance({ ...owed, paidMinor: stay.receivedMinor }),
    moves,
    next: Object.fromEntries(
      open.map(({ id, next, ours, quiet }) => [id, { next, ours, quiet }] as const),
    ),
    unplannedMinor: unplannedMinor(costMinor - stay.receivedMinor, moves),
    card: card && { name: card.masked ? cardName(card.brand, card.masked) : null },
    underWay: Object.fromEntries(begun.map((a) => [a.id, a.since])),
    online: asking.by === "link",
    asks: asking.by !== null && talk !== null,
    reach: talk === null ? "airbnb" : talk === "mail" && !d.guest?.hasEmail ? "no_address" : talk,
    whenDue: asking.byItself ? await asksWhenDue(ctx.tx, ctx.orgId, stay, sold) : null,
    rules: [...(await rulesOfStay(ctx.tx, ctx.orgId, stay, sold))],
    deposit,
    mayAskDeposit: mayAsk,
    stuck: await stuckMoney(ctx, d.id),
    bills: folios.map((f) => ({ id: f.id, label: f.label })),
    cancel: direct && live ? await cancelFeeNow(c, ctx.tx, ctx.orgId, d.id, d) : null,
    noShow,
    can: {
      charge: can("charge:create"),
      take: can("payment:capture"),
      giveBack: can("payment:refund"),
      bill: can("folio:update"),
    },
  };
}

const toStuck = (m: MoneyStuck): Stuck => ({ ...m, why: refundRefusal(m.why) });

/** Money that did not reach a guest's card, of one booking or of the whole company. */
export async function stuckMoney(ctx: ActorCtx, bookingId: string | null = null): Promise<Stuck[]> {
  const { clock } = await container();
  return (await moneyStuck(ctx.tx, ctx.orgId, clock.now().toString(), bookingId)).map(toStuck);
}

/** A line of "Money to give back" on the Financials page. */
export interface GiveBackRow extends Omit<ToGiveBack, "stuck"> {
  stuck: Stuck | null;
  /** This person may send it once more, or say what became of it. */
  may: boolean;
}

/** All money guests have to come from here (spec 11 §11.5b). */
export async function giveBackList(ctx: ActorCtx): Promise<GiveBackRow[]> {
  return (await moneyToGiveBack(await container(), ctx.tx, ctx.orgId)).map((r) => ({
    ...r,
    stuck: r.stuck && toStuck(r.stuck),
    may: ctx.can("payment:refund", { kind: "property", id: r.propertyId }),
  }));
}

// ---- what somebody does about it --------------------------------------------------------------------

/** One of the booking's own bills, or its main one. */
async function billOf(ctx: ActorCtx, bookingId: string, wanted: string | null): Promise<string> {
  const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
  if (!wanted) return billing.ensureFolio(bookingId);
  if ((await billing.folio(wanted))?.bookingId !== bookingId)
    throw new HttpProblem(404, "not_found", "This bill belongs to another reservation");
  return wanted;
}

export interface NewCharge {
  bookingId: string;
  billId: string | null;
  kind: "extra" | "cleaning_fee" | "tourist_tax" | "damage" | "adjustment";
  description: string;
  date: string;
  /** Negative for something taken off the bill. */
  amountMinor: number;
}

/** A charge written by hand; what is still to be paid follows it at once (PAY-6). */
export async function addCharge(ctx: ActorCtx, l: NewCharge): Promise<void> {
  const c = await container();
  await new DrizzleBillingRepository(ctx.tx, ctx.orgId).addLine(
    await billOf(ctx, l.bookingId, l.billId),
    { kind: l.kind, description: l.description, date: l.date, amountMinor: l.amountMinor },
    ctx.userId,
  );
  await followPayments(c, ctx.tx, ctx.orgId, l.bookingId);
}

export async function removeCharge(
  ctx: ActorCtx,
  bookingId: string,
  lineId: string,
): Promise<boolean> {
  const c = await container();
  const gone = await new DrizzleBillingRepository(ctx.tx, ctx.orgId).removeLine(bookingId, lineId);
  if (gone) await followPayments(c, ctx.tx, ctx.orgId, bookingId);
  return gone;
}

export interface NewPayment {
  bookingId: string;
  billId: string | null;
  method: PaymentMethod;
  amountMinor: number;
  /** Noon of the day it came in, or null for now. */
  receivedAt: string | null;
}

/** Money that came in outside the processor: cash, a transfer, a card terminal. */
export async function recordPayment(ctx: ActorCtx, p: NewPayment): Promise<void> {
  const c = await container();
  const paymentId = await new DrizzleBillingRepository(ctx.tx, ctx.orgId).addPayment(
    await billOf(ctx, p.bookingId, p.billId),
    {
      method: p.method,
      amountMinor: p.amountMinor,
      state: "captured",
      ...(p.receivedAt ? { receivedAt: p.receivedAt } : {}),
    },
    ctx.userId,
  );
  await moneyByHand(c, ctx.tx, ctx.orgId, { ...p, paymentId });
}

/** An amount this guest is asked for, and the address of the page they pay it on (PAY-7). */
export async function newRequest(
  ctx: ActorCtx,
  r: { bookingId: string; currency: string; amountMinor: number; dueOn: string; note: string },
): Promise<{ id: string; url: string } | "airbnb"> {
  const c = await container();
  const made = await requestPayment(c, ctx.tx, ctx.orgId, {
    ...r,
    note: r.note || null,
    requestedBy: ctx.userId,
  });
  return made === "airbnb" ? made : { ...made, url: await linkTo(ctx, r.bookingId, made.id) };
}

/** The payment page of one amount of this booking. */
export async function linkTo(ctx: ActorCtx, bookingId: string, id: string): Promise<string> {
  const c = await container();
  await plannedOf(ctx, bookingId, id);
  return paymentLink(
    { crypto: c.crypto, appUrl: c.config.NEXT_PUBLIC_APP_URL },
    ctx.tx,
    ctx.orgId,
    id,
  );
}

/** An amount still to come, of this booking and no other. */
export async function plannedOf(ctx: ActorCtx, bookingId: string, id: string) {
  const p = await new DrizzlePaymentScheduleRepository(ctx.tx, ctx.orgId).get(id);
  if (!p || p.bookingId !== bookingId)
    throw new HttpProblem(404, "not_found", "This payment belongs to another reservation");
  return p;
}

/** Whether the guest is written to on the day each amount is due. */
export const askWhenDue = async (ctx: ActorCtx, bookingId: string, ask: boolean): Promise<void> =>
  decideWhenDue(await container(), ctx.tx, ctx.orgId, bookingId, ask);
