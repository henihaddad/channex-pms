import { amountText, FakeClock, FakePaymentProvider, firstAfter, localToInstant } from "@pms/core";
import {
  DrizzleBillingRepository,
  DrizzleChannelReportRepository,
  DrizzlePaymentScheduleRepository,
  eq,
  schema,
  type Tx,
} from "@pms/db";
import {
  agreeWithPlan,
  askForPayment,
  followPayments,
  moneyLetterFor,
  type PaymentsDeps,
} from "@pms/jobs";
import type { WebContainer } from "../container";
import type { SeededStay } from "./history";

const ZONE = "Europe/Lisbon";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** So many days ago the host began to ask the guests of Booking.com for their price beforehand. */
const ASKED_SINCE = 10;
/** Who was asked two days ago or before has paid, the same evening; whoever was asked since has not. */
const PAID_WITHIN = 7 * HOUR;
const NOT_YET = 2 * DAY;
const NIGHT = { from: "20:00", to: "09:00" };

/**
 * The guests of Booking.com who booked since the host has a plan for them (spec 10 §10.4c): what was
 * agreed with them, the letter that asked for it in their conversation, and what they paid since. All
 * of it by the code that does it for a real guest, on the clock of that moment.
 */
export async function askGuests(
  c: WebContainer,
  tx: Tx,
  { orgId, userId, nowMs }: { orgId: string; userId: string; nowMs: number },
  stays: readonly SeededStay[],
): Promise<void> {
  const toCome = stays.filter(
    (s) => s.soldBy === "BookingCom" && s.cancelled === null && s.from >= 0,
  );
  const recent = (s: SeededStay) => s.booked < ASKED_SINCE * 24 * 60;
  const theirs = toCome.filter((s) => recent(s) && s.place.listing.kind === "single_unit");
  const at = (ms: number): PaymentsDeps => ({
    ...{ db: c.db.db, crypto: c.crypto, log: c.log, appUrl: c.config.NEXT_PUBLIC_APP_URL },
    ...{ clock: new FakeClock(new Date(ms).toISOString()), payments: new FakePaymentProvider() },
    // whoever writes in a conversation needs no mail
    mailer: { send: () => Promise.reject(new Error("the sample sends no mail")) },
  });
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const billing = new DrizzleBillingRepository(tx, orgId);
  for (const { bookingId, booked } of theirs) {
    const bookedMs = nowMs - booked * 60_000;
    if (!(await agreeWithPlan(at(bookedMs), tx, orgId, bookingId))) continue;
    await followPayments(at(bookedMs), tx, orgId, bookingId);
    for (const { id, dueOn, amountMinor, currency } of await schedule.list(bookingId)) {
      const first = firstAfter(bookedMs + 20 * 60_000, NIGHT, ZONE);
      const askedMs = Math.max(first, localToInstant(dueOn, "09:03", ZONE));
      if (askedMs > nowMs) continue;
      await askForPayment(at(askedMs), orgId, id, (fn) => fn(tx));
      const paidMs = askedMs + PAID_WITHIN;
      if (nowMs - askedMs < NOT_YET) continue;
      const paidAt = new Date(paidMs).toISOString();
      const paymentId = await billing.addPayment(await billing.ensureFolio(bookingId), {
        ...{ method: "card", amountMinor, state: "captured", providerRef: `sample:${id}` },
        receivedAt: paidAt,
      });
      await schedule.paid(id, paymentId, amountMinor);
      await tx
        .update(schema.paymentSchedule)
        .set({ settledAt: paidAt })
        .where(eq(schema.paymentSchedule.id, id));
      const letter = await moneyLetterFor(at(paidMs), tx, orgId, bookingId);
      if (typeof letter === "string") continue;
      const amount = amountText(amountMinor, currency, letter.who.locale);
      await letter.write("payment_received", { amount });
    }
  }

  // one card did not work: Booking.com heard of it yesterday, and asks the guest for another
  const [refused] = toCome.filter((s) => !recent(s) && s.from > 10).sort((a, b) => a.from - b.from);
  if (!refused) return;
  const reports = new DrizzleChannelReportRepository(tx, orgId);
  const told = new Date(nowMs - 26 * HOUR).toISOString();
  const { bookingId } = refused;
  const id = await reports.add({
    ...{ bookingId, kind: "invalid_card", waivedFees: false, by: userId, at: told },
  });
  if (id) await reports.settle(id, "accepted", told);
}
