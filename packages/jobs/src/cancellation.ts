import { channelKey, directBookingChange, type BookingRevisionPayload } from "@pms/core";
import { DrizzleAuditWriter, DrizzleBillingRepository, rawRows, sql, type Tx } from "@pms/db";
import { applyDirectRevision, EngineError, type EngineDeps } from "./booking-engine.js";
import type { TxRunner } from "./channels.js";
import { guestMoney } from "./guest-format.js";
import { notifyTeam } from "./notifications.js";
import { previewCancellation, refundBooking } from "./refunds.js";
import { lapseStayExtras } from "./upsells.js";

export interface CancelledStay {
  currency: string;
  feeMinor: number;
  /** What the guest is to have back, whether it went already or not. */
  backMinor: number;
  /** Sent back to the card it was paid with. */
  refundedMinor: number;
  /** What a person still has to give back: cash, a transfer, or a refund the service refused. */
  byHandMinor: number;
  /** What the guest still owes: a fee that is larger than what they paid so far. */
  dueMinor: number;
}

export interface HowCancelled {
  by: { type: "guest" } | { type: "team"; userId: string | null };
  /** False when it is not the guest who cancels, or when the team lets them go without a fee. */
  fee?: boolean;
  /** False leaves the money here for now; the reservation says what has to go back. */
  refund?: boolean;
}

/**
 * Cancels a booking that lives here (spec 08 §8.9, spec 10 §10.6): its nights open again, what
 * belonged to the stay comes off the bill, the fee of the policy goes on it, and what the guest
 * paid too much goes back to them. All of it, or nothing.
 */
export async function cancelStay(
  deps: Pick<EngineDeps, "clock" | "crypto" | "lock" | "payments" | "log">,
  tx: Tx,
  orgId: string,
  bookingId: string,
  how: HowCancelled,
): Promise<CancelledStay> {
  const nowIso = deps.clock.now().toString();
  const [last] = await rawRows<{ normalised: BookingRevisionPayload; n: number; status: string }>(
    tx,
    // the lock keeps two cancellations, or a cancellation and a payment, from passing each other
    sql`select r.normalised, b.status, (select count(*)::int from booking_revision where booking_id = b.id) as n
        from booking b join lateral (select normalised from booking_revision where booking_id = b.id order by inserted_at desc limit 1) r on true
        where b.id = ${bookingId} for update of b`,
  );
  const terms = await previewCancellation(deps, tx, orgId, bookingId, { fee: how.fee !== false });
  if (!last || !terms) throw new EngineError("not_found", "Booking not found");
  if (last.status === "cancelled")
    throw new EngineError("not_cancellable", "This booking is already cancelled");
  if (channelKey(last.normalised.otaName) !== "direct")
    throw new EngineError("not_cancellable", "This booking is cancelled where it was made");
  await applyDirectRevision(
    deps,
    tx,
    orgId,
    directBookingChange(
      { ...last.normalised, raw: {} },
      { status: "cancelled", nowIso, sequence: last.n + 1 },
    ),
    "direct_cancel",
    how.by.type === "team" ? how.by.userId : null,
  );
  // what was agreed for the stay goes first, so that nothing comes off the bill twice
  await lapseStayExtras(deps, tx, orgId, bookingId);
  const userId = how.by.type === "team" ? how.by.userId : null;
  const billing = new DrizzleBillingRepository(tx, orgId);
  const folioId = await billing.ensureFolio(bookingId);
  const after = (await previewCancellation(deps, tx, orgId, bookingId, { fee: false }))!;
  for (const c of after.credits)
    await billing.addLine(folioId, { ...c, date: terms.today }, userId ?? undefined);
  if (terms.feeMinor > 0)
    await billing.addLine(
      folioId,
      {
        kind: "cancellation_fee",
        description: "Cancellation fee",
        date: terms.today,
        amountMinor: terms.feeMinor,
      },
      userId ?? undefined,
    );
  const back =
    terms.backMinor > 0 && how.refund !== false
      ? await refundBooking(deps, tx, orgId, {
          bookingId,
          amountMinor: terms.backMinor,
          reason: how.by.type === "guest" ? "Cancelled by the guest" : "Booking cancelled",
          userId,
        })
      : { sentMinor: 0, byHandMinor: 0 };
  if (back.byHandMinor > 0) await tellWhoPays(deps, tx, orgId, bookingId, back.byHandMinor, terms);
  return {
    currency: terms.currency,
    feeMinor: terms.feeMinor,
    backMinor: terms.backMinor,
    refundedMinor: back.sentMinor,
    byHandMinor: back.byHandMinor,
    dueMinor: terms.dueMinor,
  };
}

/** Money that no program can send back is somebody's job, and they have to hear of it. */
async function tellWhoPays(
  deps: Pick<EngineDeps, "clock">,
  tx: Tx,
  orgId: string,
  bookingId: string,
  minor: number,
  terms: { currency: string },
): Promise<void> {
  const [b] = await rawRows<{ property: string; reference: string; from: string; to: string }>(
    tx,
    sql`select property_id as property, coalesce(ota_reservation_code, channex_booking_id) as reference,
          arrival_date::text as "from", departure_date::text as "to" from booking where id = ${bookingId}`,
  );
  if (!b) return;
  await notifyTeam(tx, orgId, deps.clock.now().toString(), {
    kind: "refund_by_hand",
    to: null,
    propertyId: b.property,
    params: {
      amount: guestMoney("en", minor, terms.currency),
      amount_fr: guestMoney("fr", minor, terms.currency),
      amount_ar: guestMoney("ar", minor, terms.currency),
      reference: b.reference,
      from: b.from,
      to: b.to,
    },
    path: `/reservations/${bookingId}#folio`,
    dedupeKey: `${bookingId}:${String(minor)}`,
  });
}

/** Self-service cancellation where the policy allows it (spec 10 §10.6). */
export async function guestCancel(
  deps: EngineDeps,
  orgId: string,
  bookingId: string,
  run: TxRunner,
): Promise<CancelledStay> {
  return run(async (tx) => {
    const [b] = await rawRows<{ arrival: string; timezone: string; status: string }>(
      tx,
      sql`select b.arrival_date::text as arrival, b.status, p.timezone
          from booking b join property p on p.id = b.property_id where b.id = ${bookingId}`,
    );
    if (!b) throw new EngineError("not_found", "Booking not found");
    if (b.status === "cancelled" || deps.clock.today(b.timezone).toString() >= b.arrival)
      throw new EngineError("not_cancellable", "This booking can no longer be cancelled online");
    const done = await cancelStay(deps, tx, orgId, bookingId, { by: { type: "guest" } });
    await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
      orgId: orgId as never,
      actor: { type: "guest", id: bookingId },
      action: "booking:cancel",
      subject: { kind: "booking", id: bookingId },
      after: { feeMinor: done.feeMinor, refundedMinor: done.refundedMinor },
      surface: "booking_engine",
      occurredAt: deps.clock.now().toString(),
    });
    return done;
  });
}
