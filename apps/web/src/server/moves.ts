import { addressLine, stayMovedMessage, type PropertyAddress } from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleReservationRepository,
  loadDoubleBookings,
  movesOf,
  rawRows,
  sql,
  toldSince,
  type ClashingStay,
  type DoubleBookingRow,
  type GuestShortName,
  type StayMoveRow,
} from "@pms/db";
import {
  moveBack,
  moveStay,
  placesFor,
  wayBackIsFree,
  type MoveResult,
  type WhereTo,
} from "@pms/jobs";
import { container, opsDeps } from "./container";
import { HttpProblem, notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Moving a stay and double bookings, as the console and the API see them (spec 06 §6.2b, spec 08
 * §8.4b). The rules are in @pms/core and the move itself in @pms/jobs; here is who may do it, whose
 * names stand next to it, and what still has to be said to the guest.
 */

/** Stays that need the same rooms on the same nights, or rooms that are closed. */
export interface Clash extends Omit<DoubleBookingRow, "stays" | "solvedBy"> {
  /** Who booked first comes first. */
  stays: Array<
    ClashingStay & {
      guest: GuestShortName | null;
      /** Moving this one alone ends it. */
      solves: boolean;
    }
  >;
  alertId: string | null;
  /** Somebody looked at it and said it is fine. */
  accepted: boolean;
}

/** Where a stay came from, for as long as the channel still thinks it is there. */
export interface MovedNote extends StayMoveRow {
  /** When somebody of the team wrote to the guest since. */
  toldAt: string | null;
  /** Nobody else has the old place on those nights. */
  wayBack: boolean;
}

export interface MoveView extends WhereTo {
  stay: NonNullable<WhereTo["stay"]>;
  guest: GuestShortName | null;
  clash: Clash | null;
  /** A booking of several rooms: which of them. */
  rooms: Array<{ id: string; title: string }>;
  canMove: boolean;
  /** Property-local. */
  today: string;
}

const repoOf = async (ctx: ActorCtx) =>
  new DrizzleReservationRepository(ctx.tx, ctx.orgId, (await container()).crypto);
const mayMove = (ctx: ActorCtx, propertyId: string): boolean =>
  ctx.can("booking:modify", { kind: "property", id: propertyId });

/** Every double booking that is still ahead, or those one booking is part of. */
export async function clashesOf(ctx: ActorCtx, bookingId?: string): Promise<Clash[]> {
  const today = (await container()).clock.today("UTC").toString();
  const found = (await loadDoubleBookings(ctx.tx, today)).filter(
    (d) => !bookingId || d.stays.some((s) => s.bookingId === bookingId),
  );
  if (found.length === 0) return [];
  const guests = await (
    await repoOf(ctx)
  ).shortNames([...new Set(found.flatMap((d) => d.stays.map((s) => s.bookingId)))]);
  const alerts = await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).standing([
    "double_booking",
    "booked_while_closed",
  ]);
  return found.map(({ stays, solvedBy, ...d }) => ({
    ...d,
    stays: stays.map((s) => ({
      ...s,
      guest: guests.get(s.bookingId) ?? null,
      solves: solvedBy.includes(s.bookingRoomId),
    })),
    alertId: alerts.get(d.key)?.id ?? null,
    accepted: alerts.get(d.key)?.seen ?? false,
  }));
}

export interface Whereabouts {
  /** The latest first. */
  moves: StayMoveRow[];
  /** The last one, while the channel still shows another place. */
  moved: MovedNote | null;
  clash: Clash | null;
}

export async function whereabouts(ctx: ActorCtx, bookingId: string): Promise<Whereabouts> {
  const moves = await movesOf(ctx.tx, bookingId);
  const last = moves[0];
  return {
    moves,
    moved:
      last && last.soldAs !== null
        ? {
            ...last,
            toldAt: await toldSince(ctx.tx, bookingId, last.at),
            wayBack: await wayBackIsFree(await container(), ctx.tx, bookingId),
          }
        : null,
    clash: (await clashesOf(ctx, bookingId))[0] ?? null,
  };
}

/** Everything the "Move" page shows: where to, what for, and what is in the way now. */
export async function moveView(
  ctx: ActorCtx,
  i: { bookingId: string; bookingRoomId?: string | undefined },
): Promise<MoveView> {
  const { clock } = await container();
  const where = await placesFor({ clock }, ctx.tx, {
    ...i,
    allowed: (propertyId) => mayMove(ctx, propertyId),
  });
  const { stay } = where;
  if (!stay) throw notFound();
  return {
    ...where,
    stay,
    guest: (await (await repoOf(ctx)).shortNames([stay.bookingId])).get(stay.bookingId) ?? null,
    clash: (await clashesOf(ctx, stay.bookingId))[0] ?? null,
    rooms:
      stay.rooms > 1
        ? await rawRows(
            ctx.tx,
            sql`select br.id, concat_ws(' · ', rt.title, u.name) as title from booking_room br left join unit u on u.id = br.assigned_unit_id
                left join room_type rt on rt.id = br.room_type_id where br.booking_id = ${stay.bookingId} order by br.checkin_date, br.id`,
          )
        : [],
    canMove: mayMove(ctx, stay.propertyId),
    today: clock.today(stay.timezone).toString(),
  };
}

/** What a request says about where the guest is now: it is what it was allowed for. */
export async function assertInProperty(
  ctx: ActorCtx,
  bookingId: string,
  propertyId: string,
): Promise<void> {
  const [b] = await rawRows<{ here: boolean }>(
    ctx.tx,
    sql`select property_id = ${propertyId} as here from booking where id = ${bookingId}`,
  );
  if (!b?.here) throw new HttpProblem(404, "not_found", "Reservation not found in this property");
}

export interface MoveInput {
  bookingId: string;
  bookingRoomId?: string | undefined;
  roomTypeId: string;
  keepClosed?: boolean;
}

/** Move a stay for the person asking: somewhere they may not book is nowhere they can put a guest. */
export async function moveFor(ctx: ActorCtx, i: MoveInput): Promise<MoveResult> {
  const [to] = await rawRows<{ propertyId: string }>(
    ctx.tx,
    sql`select property_id as "propertyId" from room_type where id = ${i.roomTypeId}`,
  );
  if (!to || !mayMove(ctx, to.propertyId)) return { ok: false, problem: "unknown_place" };
  return moveStay(await opsDeps(ctx.log), ctx.tx, ctx.orgId, { ...i, by: ctx.userId });
}

export async function moveBackFor(ctx: ActorCtx, bookingId: string): Promise<MoveResult> {
  return moveBack(await opsDeps(ctx.log), ctx.tx, ctx.orgId, { bookingId, by: ctx.userId });
}

/** "Your stay is somewhere else now", in the guest's language, or null when the stay has not moved. */
export async function draftAboutMove(
  ctx: ActorCtx,
  i: { bookingId: string; firstName: string; language: string | null },
): Promise<string | null> {
  const last = (await movesOf(ctx.tx, i.bookingId))[0];
  if (!last || last.soldAs === null) return null;
  const [now] = await rawRows<{
    arrival: string;
    departure: string;
    timezone: string;
    address: PropertyAddress | null;
    elsewhere: boolean;
  }>(
    ctx.tx,
    sql`select br.checkin_date::text as arrival, br.checkout_date::text as departure, p.timezone, p.address,
        p.id <> (select rt.property_id from room_type rt where rt.id = ${last.from.roomTypeId}) as elsewhere
      from booking_room br join booking b on b.id = br.booking_id join property p on p.id = b.property_id where br.id = ${last.bookingRoomId}`,
  );
  if (!now) return null;
  const today = (await container()).clock.today(now.timezone).toString();
  const staying = now.arrival < today;
  return stayMovedMessage({
    ...i,
    place: last.to.title,
    from: last.soldAs,
    address: now.elsewhere ? addressLine(now.address) : null,
    arrivalDate: staying ? today : now.arrival,
    departureDate: now.departure,
    staying,
  });
}
