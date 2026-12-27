import { z } from "zod";
import { agreeStayChange, followPlan, type StaySum } from "@pms/core";
import { DrizzleRoomsRepository, rawRows, sql } from "@pms/db";
import type { ActorCtx } from "../with-permission";
import { HttpProblem } from "../errors";
import { moveRooms, type RoomRefusal } from "../rooms";
import { changeStay, quoteStayChange, type StayQuote } from "../stays";
import { op } from "./op";

/**
 * Moving a stay for the host's assistant (spec 04 §4.7a, spec 08 §8.4): another room, other
 * dates. The rules are the calendar's own (CAL-12), and a refusal says what stands in the way.
 */

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const reservation = (i: { reservationId: string }) => ({ kind: "booking", id: i.reservationId });

/** The one stay of a reservation; with several rooms the model has to say which guest moves. */
async function stayOf(
  ctx: ActorCtx,
  i: { propertyId: string; reservationId: string },
): Promise<{ id: string; from: string; to: string; roomTypeId: string | null }> {
  const rows = await rawRows<{ id: string; from: string; to: string; roomTypeId: string | null }>(
    ctx.tx,
    sql`select br.id, br.checkin_date::text as "from", br.checkout_date::text as "to", br.room_type_id as "roomTypeId"
      from booking_room br join booking b on b.id = br.booking_id
      where b.id = ${i.reservationId} and b.property_id = ${i.propertyId} order by br.id`,
  );
  if (rows.length === 0)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  if (rows.length > 1)
    throw new HttpProblem(
      409,
      "several_rooms",
      "This reservation has several rooms",
      "Open it in OTAbridge to move one of them",
    );
  return rows[0]!;
}

async function unitNamed(
  ctx: ActorCtx,
  propertyId: string,
  stay: { from: string; to: string; roomTypeId: string | null },
  name: string,
): Promise<string> {
  const { units } = await new DrizzleRoomsRepository(ctx.tx).plan(propertyId, stay.from, stay.to);
  const wanted = name.trim().toLowerCase();
  const hits = units.filter((u) => u.name.toLowerCase() === wanted);
  const unit = hits.find((u) => u.roomTypeId === stay.roomTypeId) ?? hits[0];
  if (!unit)
    throw new HttpProblem(
      404,
      "no_such_room",
      `No room called "${name}" here`,
      `Rooms: ${units.map((u) => u.name).join(", ")}`,
    );
  return unit.id;
}

const WHY_ROOM: Record<RoomRefusal["problem"]["kind"], (r: RoomRefusal) => string> = {
  taken: (r) => `${r.other || "Another guest"} has room ${r.room} on some of these nights`,
  blocked: (r) => `Room ${r.room} is kept off sale on some of these nights`,
  out_of_order: (r) => `Room ${r.room} is out of order`,
  other_type: (r) => `Room ${r.room} is of another type than the one booked`,
  locked: (r) => `${r.guest || "The guest"}'s room is locked; unlock it in OTAbridge first`,
  left: (r) => `${r.guest || "The guest"} has already left`,
  unknown: () => "This stay is cancelled or gone",
};

export const moveReservation = op({
  name: "move_reservation",
  title: "Move a reservation to another room",
  description:
    "Give a guest another room (or a first one) in a hotel, guesthouse or any listing with several units, by the room's name (\"201\"). The turnover and the door code follow. Refused when the room is taken, blocked or of another type, or the guest's room is locked; the answer says why.",
  permission: "booking:assign_unit",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: reservation,
  schema: z.object({
    propertyId: id,
    reservationId: id,
    room: z.string().min(1).max(60).describe('The room\'s name, as in OTAbridge: "201"'),
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/room", idKey: "reservationId" },
  run: async (ctx, i) => {
    const stay = await stayOf(ctx, i);
    const unitId = await unitNamed(ctx, i.propertyId, stay, i.room);
    const r = await moveRooms(ctx, i.propertyId, [{ bookingRoomId: stay.id, unitId }]);
    if (!r.ok)
      throw new HttpProblem(
        409,
        "room_refused",
        "The guest cannot move there",
        WHY_ROOM[r.refusal.problem.kind](r.refusal),
      );
    return { reservationId: i.reservationId, room: i.room, moved: r.undo.length > 0 };
  },
});

const WHY_DATES: Record<Extract<StayQuote, { ok: false }>["why"], string> = {
  channel: "The channel that sold this stay changes its dates; do it there and it arrives here",
  cancelled: "This reservation is cancelled",
  over: "The guest has already left, or never came",
  arrived: "The guest has already checked in: only the check-out can move",
  several_rooms: "This reservation has several rooms; open it in OTAbridge",
  no_room_type: "This reservation has no room type or rate plan yet; map it first",
  full: "No room of this type is free on every night",
  room: "That room is not free on these dates",
  least: "The fees and taxes of this stay alone come to more than that total; they are at least",
};

/** What a stay comes to, part by part, all of it paid by the guest. */
const parts = (s: StaySum) => ({
  totalMinor: s.totalMinor,
  nightsMinor: s.nightsMinor,
  feesMinor: s.feesMinor,
  extrasMinor: s.extrasMinor,
  vatOnTopMinor: s.vatMinor,
  cityTaxMinor: s.cityTaxMinor,
  byHandMinor: s.otherMinor,
});

export const changeReservationDates = op({
  name: "change_reservation_dates",
  title: "Change a direct reservation's dates",
  description:
    "Move, extend or shorten a reservation sold here (phone, walk-in, booking site). First call it without confirm: it changes nothing and answers with the old and the new price, fees and taxes included (nights kept at the agreed price, nights added at today's), what the same stay would cost as a new booking, what is paid and what falls due when, any stay rule the dates break, and the room the guest would have. After the host agrees, call it again with confirm true, and totalMinor if they agreed another total. The bill and the payments follow. Writes to the guest only when sendConfirmation is true: ask the host before setting it. Airbnb, Booking.com and other channel reservations change on the channel.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: reservation,
  schema: z.object({
    propertyId: id,
    reservationId: id,
    arrivalDate: day.describe("New first night, YYYY-MM-DD"),
    departureDate: day.describe("New check-out day, YYYY-MM-DD"),
    room: z.string().min(1).max(60).optional().describe("A room by name; omit to keep the room"),
    totalMinor: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Everything the guest pays, fees and taxes included, in minor units; omit for the quoted price",
      ),
    confirm: z.boolean().default(false).describe("false: only quote. true: make the change"),
    sendConfirmation: z
      .boolean()
      .default(false)
      .describe("With confirm: email the guest the new dates, price and payment dates"),
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/dates", idKey: "reservationId" },
  run: async (ctx, i) => {
    if (i.departureDate <= i.arrivalDate)
      throw new HttpProblem(422, "dates", "departureDate must be after arrivalDate");
    const stay = await stayOf(ctx, i);
    const change = {
      propertyId: i.propertyId,
      bookingRoomId: stay.id,
      from: i.arrivalDate,
      to: i.departureDate,
      ...(i.room
        ? {
            unitId: await unitNamed(
              ctx,
              i.propertyId,
              { from: i.arrivalDate, to: i.departureDate, roomTypeId: stay.roomTypeId },
              i.room,
            ),
          }
        : {}),
    };
    const refuse = (q: Extract<StayQuote, { ok: false }>): never => {
      throw new HttpProblem(
        409,
        "dates_refused",
        "These dates cannot be set",
        [WHY_DATES[q.why], ...q.words].join(q.why === "least" ? " " : ". "),
      );
    };
    if (!i.confirm) {
      const q = await quoteStayChange(ctx, change);
      if (!q.ok) return refuse(q);
      const { basis } = q;
      const price =
        i.totalMinor === undefined ? q.price : agreeStayChange(basis.price, i.totalMinor);
      if (!price)
        return refuse({
          ok: false,
          why: "least",
          channel: null,
          words: [String(q.price.leastMinor)],
        });
      return {
        changed: false,
        reservationId: i.reservationId,
        currency: q.currency,
        before: { ...q.before, ...parts(price.before) },
        after: { ...q.after, ...parts(price.after) },
        nightsKept: price.kept,
        nightsAdded: price.added,
        nightsWithoutPrice: price.unpriced,
        discountOnAddedNights:
          i.totalMinor === undefined && price.earned
            ? { kind: price.earned.kind, percent: price.earned.bps / 100 }
            : null,
        asNewBookingMinor: basis.freshMinor,
        leastTotalMinor: price.leastMinor,
        paidMinor: basis.payment.receivedMinor,
        payments: followPlan({ ...basis.payment, totalMinor: price.after.totalMinor }).map((p) => ({
          dueOn: p.dueOn,
          amountMinor: p.amountMinor,
          for: p.name,
        })),
        rulesBroken: q.warnings,
        room: q.room ? { before: q.room.before, after: q.room.after } : null,
      };
    }
    const r = await changeStay(ctx, change, i.totalMinor ?? null, i.sendConfirmation);
    if (!r.ok) return refuse(r.quote);
    return {
      changed: true,
      reservationId: i.reservationId,
      arrivalDate: i.arrivalDate,
      departureDate: i.departureDate,
      currency: r.currency,
      totalMinor: r.totalMinor,
      needsRoom: r.waiting,
      confirmationSent: r.undo.told,
    };
  },
});

export const STAY_OPS = [moveReservation, changeReservationDates] as const;
