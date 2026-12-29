import { z } from "zod";
import { DrizzleMessagingRepository, movesOf } from "@pms/db";
import type { MoveProblem } from "@pms/jobs";
import { assertInProperty } from "../booking-scope";
import { combineFor, combineForm } from "../combined";
import { container } from "../container";
import { HttpProblem } from "../errors";
import {
  clashesOf,
  moveBackFor,
  moveFor,
  moveView,
  newsOfMove,
  type Clash,
  type MoveView,
} from "../moves";
import type { ActorCtx } from "../with-permission";
import { byProperty, id, op } from "./op";

/**
 * Nothing sold twice, for the host's assistant (spec 04 §4.7a, spec 06 §6.2a and §6.2b, spec 08
 * §8.4b): the double bookings there are, where a guest could go instead, the move itself with the
 * message to the guest, and listings that are the same rooms.
 */

const reservation = (i: { reservationId: string }) => ({ kind: "booking", id: i.reservationId });

const WHY: Record<MoveProblem, string> = {
  unknown_stay: "No such reservation, or no such room in it",
  cancelled: "The reservation is cancelled",
  over: "The guest has left",
  unmapped: "The channel sold something that is not linked to a room type here yet",
  locked:
    "The guest was promised the room they have; the host switches that off on the reservation first",
  unknown_place: "No such room type, or not one you may book",
  same_place: "The guest is there already",
  other_rooms: "One room of several cannot go to another property without the others",
  not_free: "Somebody else has it on these nights",
};

const doubleBooking = (d: Clash) => ({
  kind: d.kind === "stays" ? "too_many_guests" : "rooms_closed",
  nights: d.nights,
  tooMany: d.by,
  hostSaidItIsFine: d.accepted,
  // who booked first comes first
  stays: d.stays.map((s) => ({
    reservationId: s.bookingId,
    roomStayId: s.link ? null : s.bookingRoomId,
    linkedCalendarId: s.link?.id ?? null,
    guest: s.guest?.short ?? null,
    channel: s.link ? s.link.name : s.otaName,
    bookedAt: s.bookedAt,
    propertyId: s.propertyId,
    property: s.propertyTitle,
    roomType: s.roomTypeTitle,
    arrival: s.arrivalDate,
    departure: s.departureDate,
    movingThisOneSolvesIt: s.solves,
  })),
});

export const listDoubleBookings = op({
  name: "list_double_bookings",
  title: "List double bookings",
  description:
    "List every double booking from today on: guests who have the same rooms on the same nights (also through a linked listing, such as a villa and its flats), and guests booked on nights the rooms are closed. movingThisOneSolvesIt says whose move ends it: pass that reservationId to find_other_places, then to move_reservation. A stay with a linkedCalendarId is a guest of a site that is linked by calendar only: it has no reservation here, bookedAt is when it was first seen, and only that site can let the guest go, so move or cancel the other one. An empty list means nothing is sold twice.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/double-bookings" },
  run: async (ctx) => {
    const found = await clashesOf(ctx);
    return { total: found.length, doubleBookings: found.map(doubleBooking) };
  },
});

const place = (stay: MoveView["stay"]) => (p: MoveView["places"][number]) => ({
  propertyId: p.propertyId,
  property: p.propertyTitle,
  roomTypeId: p.roomTypeId,
  roomType: p.roomTypeTitle,
  city: p.city,
  sleeps: p.maxOccupancy,
  sleepsEverybody: p.maxOccupancy >= stay.guests,
  left: p.left,
  currency: p.currency,
  ownPriceMinor: p.priceMinor,
});

export const findOtherPlaces = op({
  name: "find_other_places",
  title: "Find another place for a guest",
  description:
    "Find where a reservation could go instead: every room type of every property that is free on all the nights that are left, the best match first (room for everybody, then the same property, the same town, the nearest price). A guest who is already in the house moves from tonight on. Nothing is changed; move_reservation does it.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    reservationId: id,
    roomStayId: id
      .optional()
      .describe("Which room, for a reservation of several (rooms in the answer lists them)"),
  }),
  rest: { method: "GET", path: "/api/v1/reservations/{id}/places", idKey: "reservationId" },
  run: async (ctx, i) => {
    const v = await moveView(ctx, { bookingId: i.reservationId, bookingRoomId: i.roomStayId });
    const { stay } = v;
    return {
      reservationId: stay.bookingId,
      roomStayId: stay.bookingRoomId,
      guest: v.guest?.short ?? null,
      guests: stay.guests,
      channel: stay.otaName,
      propertyId: stay.propertyId,
      property: stay.propertyTitle,
      roomTypeId: stay.roomTypeId,
      roomType: stay.roomTypeTitle,
      arrival: stay.arrivalDate,
      departure: stay.departureDate,
      movesFrom: v.nights?.from ?? null,
      currency: stay.currency,
      guestPaysMinor: v.amountMinor,
      cannotMove: v.problem ? WHY[v.problem] : null,
      rooms: v.rooms.map((r) => ({ roomStayId: r.id, title: r.title })),
      doubleBooking: v.clash ? doubleBooking(v.clash) : null,
      places: v.places.map(place(stay)),
    };
  },
});

/** The words about the move, and the conversation they belong in. */
async function aboutTheMove(ctx: ActorCtx, bookingId: string) {
  const { crypto } = await container();
  const messaging = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto);
  const text = await newsOfMove(ctx, messaging, bookingId);
  if (!text) return null;
  const thread = await messaging.threadForBooking(bookingId);
  return { conversationId: thread?.id ?? null, suggestedMessage: text };
}

export const moveReservation = op({
  name: "move_reservation",
  title: "Move a reservation to another place",
  description:
    "Move a stay to another room type or property: pass the roomTypeId of a place from find_other_places. The guest keeps the dates and the price; the calendar of both places, cleaning, door code, bill and conversation follow. The channel keeps showing the old place, so tell the guest: tellTheGuest has the message and the conversationId for send_message (null: start_conversation gives one). back=true puts the stay back where it was. Ask the host before moving a guest who is already in the house. For another room of the same type use assign_room.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: reservation,
  schema: z.object({
    propertyId: id.describe("The property the guest is in now"),
    reservationId: id,
    roomStayId: id.optional().describe("Which room, for a reservation of several"),
    roomTypeId: id.optional().describe("Where to; leave it out with back=true"),
    back: z.boolean().default(false).describe("Undo the last move instead"),
    keepOldPlaceClosed: z
      .boolean()
      .default(false)
      .describe("Something is broken there: keep the old place closed on these nights"),
  }),
  rest: { method: "POST", path: "/api/v1/reservations/{id}/move", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    if (i.back === (i.roomTypeId !== undefined))
      throw new HttpProblem(422, "move.where", "Pass roomTypeId, or back=true, and not both");
    const r = i.roomTypeId
      ? await moveFor(ctx, {
          bookingId: i.reservationId,
          bookingRoomId: i.roomStayId,
          roomTypeId: i.roomTypeId,
          keepClosed: i.keepOldPlaceClosed,
        })
      : await moveBackFor(ctx, i.reservationId);
    if (!r.ok)
      throw new HttpProblem(
        r.problem === "not_free" ? 409 : 422,
        `move.${r.problem}`,
        WHY[r.problem],
        r.nights?.length
          ? `Taken on ${r.nights.join(", ")}. Call find_other_places again.`
          : undefined,
      );
    const last = (await movesOf(ctx.tx, i.reservationId))[0];
    return {
      moved: true,
      reservationId: i.reservationId,
      propertyId: r.place.propertyId,
      property: r.place.propertyTitle,
      roomTypeId: r.place.roomTypeId,
      roomType: r.place.roomTypeTitle,
      arrival: r.stay.arrivalDate,
      departure: r.stay.departureDate,
      channelStillShows: last?.soldAs ?? null,
      tellTheGuest: await aboutTheMove(ctx, i.reservationId),
      note: "Both calendars are saved and queued for every connected channel.",
    };
  },
});

const COMBINE = {
  itself: "A listing cannot be part of itself",
  already: "The same part is listed twice",
  circle: "The part is made of the whole already",
  never: "The whole would need more units than there are",
  unknown: "No such room type, or not one you may change",
} as const;

export const combineListings = op({
  name: "combine_listings",
  title: "Say that listings are the same rooms",
  description:
    "Say what a listing is made of (a villa and its two flats, a house and its rooms), so that selling one closes the others on every channel. roomTypeId is the whole, madeOf its parts from list_properties; an empty madeOf sells it on its own again. dryRun=true (the default) saves nothing and says which nights would close or open and which guests turn out to be double-booked: show that to the host first, then call again with dryRun=false.",
  permission: "room_type:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "room_type", id: i.roomTypeId }),
  schema: z.object({
    propertyId: id.describe("The property of the whole"),
    roomTypeId: id.describe("The whole"),
    madeOf: z
      .array(z.object({ roomTypeId: id, units: z.number().int().min(1).max(500).default(1) }))
      .max(50)
      .describe("Its parts, and how many units of each one whole takes"),
    dryRun: z.boolean().default(true),
  }),
  looks: (i) => i.dryRun,
  rest: { method: "POST", path: "/api/v1/combined-listings" },
  run: async (ctx, i) => {
    const { places } = await combineForm(ctx);
    if (places.find((p) => p.id === i.roomTypeId)?.propertyId !== i.propertyId)
      throw new HttpProblem(404, "not_found", "No such room type in this property");
    const r = await combineFor(
      ctx,
      {
        wholeId: i.roomTypeId,
        parts: i.madeOf.map((p) => ({ partId: p.roomTypeId, units: p.units })),
      },
      { dryRun: i.dryRun },
    );
    if (!r.ok) {
      const which = places.find((p) => p.id === r.partId)?.title ?? r.partId;
      throw new HttpProblem(422, `combine.${r.problem}`, COMBINE[r.problem], which);
    }
    return {
      saved: !i.dryRun,
      // nights from today on, as dates
      changes: r.changes.map((c) => ({
        propertyId: c.propertyId,
        property: c.propertyTitle,
        roomTypeId: c.id,
        roomType: c.title,
        closes: c.closes,
        opens: c.opens,
        fewerLeft: c.fewer,
        moreLeft: c.more,
      })),
      doubleBookings: r.clashes.map((d) => ({
        nights: d.nights,
        reservationIds: d.stays.flatMap((s) => s.bookingId ?? []),
      })),
      note: i.dryRun
        ? "Nothing was saved. Call again with dryRun=false when the host agrees."
        : "Saved. Every calendar in the group is queued for its channels.",
    };
  },
});

export const MOVE_OPS = [
  listDoubleBookings,
  findOtherPlaces,
  moveReservation,
  combineListings,
] as const;
