import {
  channelKey,
  OUR_CHARGES,
  planPayments,
  stayBill,
  stayMoney,
  type DomainEvent,
  type PaymentPlan,
  type RevisionDiff,
} from "@pms/core";
import {
  absentRooms,
  asSystem,
  claimEvent,
  DrizzleBillingRepository,
  DrizzlePaymentPlanRepository,
  type Tx,
} from "@pms/db";
import type { TxRunner } from "../channels.js";
import { FOLLOWERS } from "../followers.js";
import { closeDeposit, waiveDeposit } from "./deposit.js";
import { sendRefund, writeRefund, type GiveBackResult, type WrittenRefund } from "./refund.js";
import {
  GuestMoneyError,
  moneyRepo,
  SYSTEM,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";
import { mayAskForMoney } from "./write.js";

/**
 * What a stay agrees to pay and when (spec 10 §10.4c): the payments of the plan that covers it, and
 * its damage deposit. Written once; a plan that changes later changes the next booking. Null when
 * no plan covers the stay, or it has an agreement already.
 */
export async function agreeWithPlan(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; plan?: PaymentPlan; by: MoneyActor },
): Promise<{ instalments: number; deposit: boolean } | null> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso, true);
  if (!stay || stay.status === "cancelled") return null;
  if (stay.agreed.some((i) => i.state !== "cancelled")) return null;
  const plan =
    input.plan ??
    (await new DrizzlePaymentPlanRepository(tx, orgId).for({ ...stay, channel: stay.otaName }));
  if (!plan) return null;
  const channel = channelKey(stay.otaName);
  // a virtual card means the guest has paid the channel, whatever "collected by" says
  const guestPaysHere =
    stay.paymentCollect !== "ota" &&
    !(await repo.paidByVirtualCard(input.bookingId)) &&
    mayAskForMoney(stay) &&
    (channel === "direct" || stay.paymentCollect === "property" || input.by.type === "user");
  const instalments = guestPaysHere
    ? planPayments({
        plan,
        totalMinor: stayBill(stay),
        currency: stay.currency,
        arrival: stay.arrival,
        bookedOn: stay.bookedOn,
      })
    : [];
  await repo.saveAgreement(input.bookingId, stay.currency, instalments);
  // a deposit is between the guest and the host, also when the channel took the price, but then
  // only for a plan that names the channel: nobody is asked for one by accident
  const wantsDeposit =
    plan.deposit !== null &&
    mayAskForMoney(stay) &&
    (guestPaysHere || plan.channels.includes(channel));
  if (wantsDeposit && !(await repo.deposit(input.bookingId)))
    await repo.addDeposit({
      bookingId: input.bookingId,
      currency: stay.currency,
      createdBy: input.by.type === "user" ? input.by.id : null,
      createdAt: nowIso,
      ...plan.deposit!,
    });
  // money that came in before the agreement pays its first parts
  await repo.refreshAgreement(input.bookingId, nowIso);
  return { instalments: instalments.length, deposit: wantsDeposit };
}

/**
 * Consumer of booking.revision_applied for the guest's money: a stay booked on a channel where the
 * host collects gets the payments of its plan, and every change (other dates, another price, a
 * cancellation) is worked through them. What the channel collects is none of our business.
 */
export async function followStayMoney(deps: GuestMoneyDeps, event: DomainEvent): Promise<void> {
  const { bookingId, diff } = event.payload as { bookingId: string; diff: RevisionDiff };
  await asSystem(deps.db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, FOLLOWERS.money, event.dedupeKey))) return;
    const nowIso = deps.clock.now().toString();
    const repo = moneyRepo(tx, event.orgId);
    const billing = new DrizzleBillingRepository(tx, event.orgId);
    const stay = await repo.facts(bookingId, nowIso, true);
    if (!stay) return;
    if (stay.status === "cancelled") {
      // the channel ended it: what the guest was going to have here comes off the bill as well
      await billing.reverseUnused(bookingId, stay.today);
      await waiveDeposit(deps, tx, event.orgId, { bookingId, by: SYSTEM });
    }
    // a no-show whose guest changed the stay with the channel comes after all
    else if (diff.expectedAgain)
      await writeExpectedAgain(tx, event.orgId, {
        bookingId,
        bookingRoomIds: diff.expectedAgain,
        today: stay.today,
        by: SYSTEM.id,
      });
    // and so does what a cancellation took off, when the channel takes that back
    else if (diff.statusChanged?.from === "cancelled")
      await billing.bringBackUnused(bookingId, { today: stay.today, by: SYSTEM.id });
    // direct stays agree at the checkout or with whoever booked them; those a channel hands over
    // on the day it is connected were agreed long ago, and their guests must not be asked again
    else if (
      diff.first &&
      channelKey(stay.otaName) !== "direct" &&
      !(await repo.cameWithConnection(bookingId))
    )
      await agreeWithPlan(deps, tx, event.orgId, { bookingId, by: SYSTEM });
    await repo.refreshAgreement(bookingId, nowIso);
  });
}

/**
 * What a cancellation means for the guest's money (spec 10 §10.6): what they never had comes off
 * the bill, the fee goes on it, an open deposit is not asked for any more, and what they paid too
 * much is written down as going back to their card. `sendRefund` then moves it; cash is left for a
 * person to give back, and the reservation says how much.
 */
export async function writeCancellation(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; feeMinor: number; by: MoneyActor },
): Promise<WrittenRefund> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const billing = new DrizzleBillingRepository(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso, true);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  await billing.reverseUnused(input.bookingId, stay.today);
  if (input.feeMinor > 0)
    await billing.addLine(
      await billing.ensureFolio(input.bookingId),
      {
        kind: "cancellation_fee",
        description: OUR_CHARGES.cancellation_fee,
        date: stay.today,
        amountMinor: input.feeMinor,
        postingKey: `cancellation:${input.bookingId}`,
      },
      input.by.id,
    );
  await waiveDeposit(deps, tx, orgId, { bookingId: input.bookingId, by: input.by });
  return backToCard(deps, tx, orgId, { ...input, reason: "Cancelled" });
}

const noShowFee = (bookingRoomId: string, today: string, amountMinor: number) => ({
  kind: "no_show_fee" as const,
  description: OUR_CHARGES.no_show_fee,
  date: today,
  amountMinor,
  postingKey: `no_show_fee:${bookingRoomId}`,
});

/**
 * The guest never came (spec 08 §8.10), as `writeAbsence` has written down. The nights of the room
 * are not charged any more; what of them stood on the bill comes off. Where we collect the price the
 * fee goes on it, and what they paid beyond that goes back to their card. What a channel collects is
 * between it and its guest: nothing is charged here.
 */
export async function writeNoShow(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: {
    bookingId: string;
    bookingRoomId: string;
    feeMinor: number;
    /** No other room of the booking is expected or in use: nothing more comes of this stay. */
    over: boolean;
    by: MoneyActor;
  },
): Promise<WrittenRefund> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const billing = new DrizzleBillingRepository(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso, true);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  const { bookingId, bookingRoomId } = input;
  const o = { today: stay.today, by: input.by.id };
  await billing.takeOffNights(bookingId, bookingRoomId, o);
  if (input.over) {
    await billing.reverseUnused(bookingId, stay.today);
    await waiveDeposit(deps, tx, orgId, { bookingId, by: input.by });
  }
  if (stay.paymentCollect === "ota")
    return { bookingId, cards: [], byHandMinor: 0, discountMinor: 0 };
  await billing.chargeExactly(bookingId, noShowFee(bookingRoomId, stay.today, input.feeMinor), o);
  return backToCard(deps, tx, orgId, { ...input, reason: "No-show" });
}

/**
 * They come after all: the fee is not charged any more, and their nights and extras stand on the
 * bill as if nobody had taken them off. Money that went back to the guest stays with them and is
 * owed again; a deposit that was let go is not asked for by itself a second time.
 */
export async function writeExpectedAgain(
  tx: Tx,
  orgId: string,
  i: { bookingId: string; bookingRoomIds: readonly string[]; today: string; by: string },
): Promise<void> {
  const billing = new DrizzleBillingRepository(tx, orgId);
  const absent = await absentRooms(tx, i.bookingId);
  const back = i.bookingRoomIds.filter((id) => !absent.has(id));
  if (back.length === 0) return;
  for (const id of back) {
    await billing.chargeExactly(i.bookingId, noShowFee(id, i.today, 0), i);
    await billing.putOnNights(i.bookingId, id, i);
  }
  await billing.bringBackUnused(i.bookingId, i);
}

/** What the guest has paid too much now, written down as going back to their card. */
async function backToCard(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; reason: string; by: MoneyActor },
): Promise<WrittenRefund> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  await repo.refreshAgreement(input.bookingId, nowIso);
  const after = (await repo.facts(input.bookingId, nowIso))!;
  const { balance } = stayMoney(after, after.today);
  if (balance.kind !== "back")
    return { bookingId: input.bookingId, cards: [], byHandMinor: 0, discountMinor: 0 };
  return writeRefund(deps, tx, orgId, {
    bookingId: input.bookingId,
    amountMinor: balance.backMinor,
    reason: input.reason,
    lowerPrice: false,
    cardOnly: true,
    by: input.by,
  });
}

/** Move what was written: the refund, and a deposit the guest had left already. */
export async function finishCancellation(
  deps: GuestMoneyDeps,
  orgId: string,
  written: WrittenRefund,
  by: MoneyActor,
  run: TxRunner,
): Promise<GiveBackResult> {
  const result = await sendRefund(deps, orgId, written, run);
  const d = await run((tx) => moneyRepo(tx, orgId).deposit(written.bookingId));
  if (d?.state === "held" && d.how !== "cash")
    await closeDeposit(
      deps,
      orgId,
      { bookingId: written.bookingId, damageMinor: 0, reason: "", by },
      run,
    );
  return result;
}
