import {
  DIRECT_SOURCES,
  checkSellable,
  directBookingRevision,
  Id,
  LocalDate,
  planPayments,
  spreadTotal,
  type BookingRevisionPayload,
  type Instalment,
} from "@pms/core";
import {
  DrizzleAriStore,
  DrizzleBillingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentRuleRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
} from "@pms/db";
import { applyDirectRevision, cancelStay, recomputeAvailability } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";

/** Bookings this system owns end to end; OTA bookings are modified at the OTA (spec 08 §8.4). */
export { DIRECT_SOURCES };

/** The sellability check and price the staff form shows before saving; the same check the create runs. */
export async function staffCheck(
  ctx: ActorCtx,
  i: {
    propertyId: string;
    roomTypeId: string;
    ratePlanId: string;
    arrivalDate: string;
    departureDate: string;
    /** Nights that are kept free for this very guest (spec 08 §8.11a). */
    kept?: string | undefined;
  },
) {
  const rateCells = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).rateCells(
    i.ratePlanId,
    i.arrivalDate,
    i.departureDate,
  );
  const avail = await new DrizzleAriStore(ctx.tx).loadDesired(
    i.propertyId,
    i.arrivalDate,
    i.departureDate,
  );
  const held = i.kept ? await keptNights(ctx, i.kept, i) : null;
  const check = checkSellable({
    arrivalDate: i.arrivalDate,
    departureDate: i.departureDate,
    rateCells,
    availability: new Map(
      avail.availability
        .filter((a) => a.roomTypeId === i.roomTypeId)
        .map((a) => [
          a.date,
          a.availability + (held && a.date >= held.from && a.date < held.to ? 1 : 0),
        ]),
    ),
  });
  const [prop] = await rawRows<{ currency: string }>(
    ctx.tx,
    sql`select currency from property where id = ${i.propertyId}`,
  );
  const first = rateCells.find((c) => c.date === i.arrivalDate)?.values;
  const longest = Math.max(first?.minStayArrival ?? 0, first?.minStay ?? 0);
  const minStay = longest > 1 ? longest : null;
  return { check, currency: prop?.currency ?? "EUR", minStay };
}

/** The nights somebody kept free in this listing, while they are. */
async function keptNights(
  ctx: ActorCtx,
  blockId: string,
  at: { propertyId: string; roomTypeId: string },
): Promise<{ from: string; to: string } | null> {
  if (!/^[0-9a-f-]{36}$/.test(blockId)) return null;
  const [b] = await rawRows<{ from: string; to: string }>(
    ctx.tx,
    sql`select date_from::text as "from", date_to::text as "to" from unit_block where id = ${blockId}
          and property_id = ${at.propertyId} and room_type_id = ${at.roomTypeId} and reason = 'rebooking' and cancelled_at is null`,
  );
  return b ?? null;
}

/** One apply path for staff, phone, walk-in and direct bookings (spec 08 §8.11); the engine uses the same function. */
export async function applyDirect(ctx: ActorCtx, rev: BookingRevisionPayload): Promise<string> {
  const c = await container();
  return applyDirectRevision(c, ctx.tx, ctx.orgId, rev, "direct_booking", ctx.userId);
}

export interface StaffBookingInput {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  /** First night and check-out day: a half-open stay (rule 5). */
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  guest: { name: string; surname: string };
  email?: string | undefined;
  phone?: string | undefined;
  language?: string | undefined;
  /** A total typed over the rate plan's price, in minor units; null keeps the plan's price. */
  totalMinor: number | null;
  /** Money already received at booking: recorded on the folio as a payment. */
  payment: "later" | "card" | "cash" | "bank_transfer";
  note?: string | undefined;
  source: "staff" | "phone" | "walk_in" | "direct";
  /** The closed nights that were kept free for this guest: they open with the booking. */
  kept?: string | undefined;
  /** The payment rules ask for the money on their days (spec 10 §10.4b). */
  byRules?: boolean | undefined;
}

/**
 * What the payment rules ask of a stay that the team books. Nobody paid at a checkout, so the
 * rules "at booking confirmation" count as well, and are due today.
 */
export async function ruledPayments(
  ctx: ActorCtx,
  stay: { propertyId: string; arrivalDate: string; totalMinor: number; currency: string },
): Promise<{ today: string; list: Instalment[] }> {
  const c = await container();
  const [p] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where id = ${stay.propertyId}`,
  );
  const today = c.clock.today(p?.timezone ?? "UTC").toString();
  const list = planPayments({
    rules: await new DrizzlePaymentRuleRepository(ctx.tx, ctx.orgId).listRules(),
    totalMinor: stay.totalMinor,
    currency: stay.currency,
    propertyId: stay.propertyId,
    channel: "direct",
    arrival: stay.arrivalDate,
    bookedOn: today,
  });
  return { today, list };
}

/**
 * A staff, phone, walk-in or API booking (spec 08 §8.11): checked against local availability
 * and restrictions, priced from the rate plan unless a total is given, applied through the
 * one direct-booking path, and pushed to the channels by the worker.
 */
export async function createStaffBooking(
  ctx: ActorCtx,
  input: StaffBookingInput,
): Promise<{ ok: true; bookingId: string } | { ok: false; error: string; reasons: string[] }> {
  const c = await container();
  const { check, currency } = await staffCheck(ctx, input);
  const priced =
    input.totalMinor !== null && check.ok
      ? {
          ...check,
          nightly: spreadTotal(check.nightly, input.totalMinor),
          totalMinor: input.totalMinor,
        }
      : check;
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId: input.propertyId,
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      arrivalDate: input.arrivalDate,
      departureDate: input.departureDate,
      currency,
      occupancy: { adults: input.adults, children: input.children, infants: 0 },
      customer: {
        ...input.guest,
        ...(input.email ? { email: input.email } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.language ? { language: input.language } : {}),
      },
      source: input.source,
      nowIso: c.clock.now().toString(),
    },
    priced,
  );
  if (!rev.ok) return { ok: false, error: rev.error.message, reasons: check.reasons };
  if (input.kept) await openKept(ctx, input.kept, input);
  const id = await applyDirect(ctx, rev.value);
  if (input.payment !== "later") {
    const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
    await billing.addPayment(
      await billing.ensureFolio(id),
      { method: input.payment, amountMinor: priced.totalMinor, state: "captured" },
      ctx.userId,
    );
  } else if (input.byRules)
    await new DrizzlePaymentRuleRepository(ctx.tx, ctx.orgId).saveSchedule(
      id,
      currency,
      (await ruledPayments(ctx, { ...input, totalMinor: priced.totalMinor, currency })).list,
    );
  if (input.note?.trim())
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: id,
      body: input.note.trim(),
      authorId: ctx.userId,
    });
  return { ok: true, bookingId: id };
}

/** In the same transaction as the booking that takes the nights, so nobody can get in between. */
async function openKept(
  ctx: ActorCtx,
  blockId: string,
  at: { propertyId: string; roomTypeId: string },
): Promise<void> {
  const nights = await keptNights(ctx, blockId, at);
  if (!nights) return;
  const c = await container();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).cancelBlock(blockId);
  await recomputeAvailability(
    ctx.tx,
    ctx.orgId,
    at.propertyId,
    at.roomTypeId,
    nights.from,
    LocalDate.parse(nights.to).minusDays(1).toString(),
    c.clock.now().epochMilliseconds,
    "rebooking",
  );
}

/** A direct booking cancels here with the fee of the policy; an OTA booking is cancelled at the OTA. */
export async function cancelDirectBooking(
  ctx: ActorCtx,
  bookingId: string,
  propertyId: string,
  /** `fee: false`: it is not the guest who is cancelling, or the host lets them go without one. */
  opts: { fee?: boolean } = {},
): Promise<{ cancellationFeeMinor: number; toGiveBackMinor: number; currency: string }> {
  const c = await container();
  const d = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).detail(bookingId);
  if (!d || d.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  if (!DIRECT_SOURCES.includes(d.otaName ?? ""))
    throw new HttpProblem(
      409,
      "ota_booking",
      "OTA bookings are modified at the OTA",
      `Cancel ${d.otaName ?? "this booking"} on the channel; the cancellation comes back here on its own`,
    );
  if (d.status === "cancelled")
    throw new HttpProblem(409, "already_cancelled", "This reservation is already cancelled");
  // giving money back is a permission of its own: the reservation says how much, and has the button
  const done = await cancelStay(c, ctx.tx, ctx.orgId, bookingId, {
    by: { type: "team", userId: ctx.userId },
    fee: opts.fee !== false,
    refund: false,
  });
  return {
    cancellationFeeMinor: done.feeMinor,
    toGiveBackMinor: done.backMinor,
    currency: done.currency,
  };
}
