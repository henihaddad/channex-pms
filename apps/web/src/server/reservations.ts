import { soldHere, turnedAway, type BookingRevisionPayload } from "@pms/core";
import {
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  DrizzleRoomsRepository,
  lockStay,
  rawRows,
  sql,
} from "@pms/db";
import {
  applyDirectRevision,
  askConfirmation,
  bookStaffStay,
  cancelFeeNow,
  cancelStay,
  type StaffBooking,
  type StaffPrice,
} from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { guestsOf } from "./guests";
import { moveRooms, roomChoices } from "./rooms";

/** One apply path for staff, phone, walk-in and direct bookings (spec 08 §8.11); the engine uses the same function. */
export async function applyDirect(ctx: ActorCtx, rev: BookingRevisionPayload): Promise<string> {
  const c = await container();
  return applyDirectRevision(c, ctx.tx, ctx.orgId, rev, "direct_booking");
}

export interface StaffBookingInput extends Omit<StaffBooking, "createdBy"> {
  /** The very room the guest was promised, where the type has several; otherwise given later. */
  unitId?: string | undefined;
  note?: string | undefined;
  /** The guest on file whom somebody picked: the stay is theirs, whatever else is typed. */
  guestId?: string | undefined;
  /** The guest who is not wanted back, once somebody has read why and books anyway (GST-5). */
  despite?: string | true | undefined;
}
export type StaffBookingResult =
  | { ok: true; bookingId: string; price: StaffPrice }
  | {
      ok: false;
      error: string;
      reasons: string[];
      price: StaffPrice | null;
      unwanted?: Unwanted;
    };

/** Somebody the host does not want back: who, and what was written down about them. */
export interface Unwanted {
  person: string;
  why: string;
}

/**
 * Whether this is somebody whom the host does not want back: the one that was picked, or whoever has
 * this address or number. A name alone is no reason to stop a booking; the reservation says it then.
 */
async function unwantedGuest(ctx: ActorCtx, input: StaffBookingInput): Promise<Unwanted | null> {
  const guests = await guestsOf(ctx);
  const picked = input.guestId ? (await guests.standing(input.guestId))?.unwanted : null;
  if (picked && turnedAway(picked.by)) return { person: picked.person, why: picked.why };
  const found = await guests.notWanted({
    ...input.guest,
    email: input.email ?? null,
    phone: input.phone ?? null,
  });
  return found && turnedAway(found.by)
    ? { person: found.guest.person, why: found.guest.why }
    : null;
}

/**
 * A staff, phone, walk-in or API booking (spec 08 §8.11): checked against local availability
 * and restrictions, priced like the website unless a total is given, applied through the one
 * direct-booking path, and pushed to the channels by the worker.
 */
export async function createStaffBooking(
  ctx: ActorCtx,
  input: StaffBookingInput,
): Promise<StaffBookingResult> {
  const c = await container();
  const unwanted = await unwantedGuest(ctx, input);
  if (unwanted && input.despite !== true && input.despite !== unwanted.person)
    return {
      ok: false,
      error: "The host does not want this guest back",
      reasons: [],
      price: null,
      unwanted,
    };
  if (input.unitId) {
    // held until the booking is written, so nobody else can be given the room in between
    await new DrizzleRoomsRepository(ctx.tx).lockProperty(input.propertyId);
    const room = (await roomChoices(ctx, input)).find((r) => r.id === input.unitId);
    if (room && !room.free)
      return {
        ok: false,
        error: `Room ${room.name} is taken`,
        reasons: [`room_taken:${room.name}`],
        price: null,
      };
  }
  const r = await bookStaffStay(c, ctx.tx, ctx.orgId, { ...input, createdBy: ctx.userId });
  if (!r.ok)
    return {
      ok: false,
      error: r.error,
      reasons: [...r.price.blocked, ...r.price.broken],
      price: r.price,
    };
  if (input.guestId) await giveGuest(ctx, r.bookingId, input.guestId);
  if (input.unitId) await giveRoom(ctx, input.propertyId, r.bookingId, input.unitId);
  if (input.note?.trim())
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: r.bookingId,
      body: input.note.trim(),
      authorId: ctx.userId,
    });
  return r;
}

/** The stay goes to the guest who was picked for it, unless they were erased meanwhile. */
async function giveGuest(ctx: ActorCtx, bookingId: string, guestId: string): Promise<void> {
  const guests = await guestsOf(ctx);
  const known = await guests.standing(guestId);
  if (known && !known.erasedAt) await guests.bookedFor(bookingId, known.person);
}

/** Put a booking's only room where the host asked. */
async function giveRoom(
  ctx: ActorCtx,
  propertyId: string,
  bookingId: string,
  unitId: string,
): Promise<void> {
  const [r] = await rawRows<{ id: string }>(
    ctx.tx,
    sql`select id from booking_room where booking_id = ${bookingId} order by id limit 1`,
  );
  if (r) await moveRooms(ctx, propertyId, [{ bookingRoomId: r.id, unitId }]);
}

/**
 * A direct booking is cancelled here, at the fee the policy it was booked on asks for unless the host
 * waives it; what the guest paid beyond that goes back to their card (PAY-9). A channel's
 * booking is cancelled on the channel.
 */
export async function cancelDirectBooking(
  ctx: ActorCtx,
  bookingId: string,
  propertyId: string,
  opts: { waiveFee?: boolean; tell?: boolean } = {},
): Promise<{ cancellationFeeMinor: number; refundMinor: number; currency: string }> {
  const c = await container();
  await lockStay(ctx.tx, bookingId);
  const d = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).detail(bookingId);
  if (!d || d.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  if (!soldHere(d.otaName))
    throw new HttpProblem(
      409,
      "ota_booking",
      "OTA bookings are modified at the OTA",
      `Cancel ${d.otaName ?? "this booking"} on the channel; the cancellation comes back here on its own`,
    );
  if (d.status === "cancelled")
    throw new HttpProblem(409, "already_cancelled", "This reservation is already cancelled");
  if (d.rooms.some((r) => r.stayState === "checked_in" || r.stayState === "checked_out"))
    throw new HttpProblem(
      409,
      "already_arrived",
      "The guest has already arrived",
      "Change the departure date if they leave early, or check them out",
    );
  const cost = (await cancelFeeNow(c, ctx.tx, ctx.orgId, bookingId, d))!;
  const feeMinor = opts.waiveFee ? 0 : cost.feeMinor;
  const { backMinor } = await cancelStay(c, ctx.tx, ctx.orgId, bookingId, {
    ...cost,
    feeMinor,
    reason: "Cancelled by the host",
    createdBy: ctx.userId,
  });
  if (opts.tell)
    await askConfirmation(c, ctx.tx, ctx.orgId, bookingId, { cancelled: { feeMinor, backMinor } });
  return { cancellationFeeMinor: feeMinor, refundMinor: backMinor, currency: d.currency };
}
