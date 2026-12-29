import {
  addressLine,
  givenName,
  guestLanguage,
  shortName,
  stayMovedMessage,
  type PostalAddress,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  loadDoubleBookings,
  movesOf,
  rawRows,
  sql,
  toldSince,
  type ClashingGuest,
  type ClashingStay,
  type DoubleBookingRow,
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
import { notFound } from "./errors";
import type { ActorCtx } from "./with-permission";

/**
 * Moving a stay and double bookings, as the console and the API see them (spec 06 §6.2b, spec 08
 * §8.4b). The rules are in @pms/core and the move itself in @pms/jobs; here is who may do it, whose
 * names stand next to it, and what still has to be said to the guest.
 */

/** A guest on a page somebody else may look at: "Camille" and "Camille L.". */
export interface GuestShortName {
  first: string;
  short: string;
}

/** Somebody who wants a place that somebody else has. */
export type ClashStay = OurClashStay | (ClashingGuest & Named);
/** One of ours: only a stay with a booking can go somewhere else from here (spec 06 §6.7a). */
export type OurClashStay = ClashingStay & Named;
interface Named {
  /** Null when nobody knows; of a guest in a linked calendar nobody ever does. */
  guest: GuestShortName | null;
  /** Moving this one alone ends it. */
  solves: boolean;
}

/** Stays that need the same rooms on the same nights, or rooms that are closed. */
export interface Clash extends Omit<DoubleBookingRow, "stays" | "solvedBy"> {
  /** Who booked first comes first. */
  stays: ClashStay[];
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

export const mayMove = (ctx: ActorCtx, propertyId: string): boolean =>
  ctx.can("booking:modify", { kind: "property", id: propertyId });

export async function guestsOf(
  ctx: Pick<ActorCtx, "tx" | "orgId">,
  bookingIds: ReadonlyArray<string | null>,
): Promise<Map<string, GuestShortName>> {
  const { crypto } = await container();
  const names = await new DrizzleJourneyRepository(ctx.tx, ctx.orgId, crypto).guestNames([
    ...new Set(bookingIds.filter((id) => id !== null)),
  ]);
  return new Map(
    [...names].map(([id, name]) => {
      const short = shortName(name);
      return [id, { first: givenName(name) ?? short, short }];
    }),
  );
}

/** Every double booking that is still ahead, or those one booking is part of. */
export async function clashesOf(ctx: ActorCtx, bookingId?: string): Promise<Clash[]> {
  const nowIso = (await container()).clock.now().toString();
  const found = (await loadDoubleBookings(ctx.tx, nowIso)).filter(
    (d) => !bookingId || d.stays.some((s) => s.bookingId === bookingId),
  );
  if (found.length === 0) return [];
  const guests = await guestsOf(
    ctx,
    found.flatMap((d) => d.stays.map((s) => s.bookingId)),
  );
  const alerts = await new DrizzleAnalyticsRepository(ctx.tx, ctx.orgId).standing([
    "double_booking",
    "booked_while_closed",
  ]);
  return found.map(({ stays, solvedBy, ...d }) => ({
    ...d,
    stays: stays.map((s) =>
      s.link
        ? { ...s, guest: null, solves: false }
        : {
            ...s,
            guest: guests.get(s.bookingId) ?? null,
            solves: solvedBy.includes(s.bookingRoomId),
          },
    ),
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
  /** What the person looking may do about it here. */
  may: { move: boolean; tell: boolean };
}

export async function whereabouts(
  ctx: ActorCtx,
  { bookingId, propertyId }: { bookingId: string; propertyId: string },
): Promise<Whereabouts> {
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
    may: {
      move: mayMove(ctx, propertyId),
      tell: ctx.can("message:send", { kind: "property", id: propertyId }),
    },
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
    guest: (await guestsOf(ctx, [stay.bookingId])).get(stay.bookingId) ?? null,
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

/** "Your stay is somewhere else now", in the guest's language; null when the stay has not moved. */
export async function newsOfMove(
  ctx: ActorCtx,
  messaging: DrizzleMessagingRepository,
  bookingId: string,
): Promise<string | null> {
  const last = (await movesOf(ctx.tx, bookingId))[0];
  if (!last || last.soldAs === null) return null;
  const [now] = await rawRows<{
    arrival: string;
    departure: string;
    timezone: string;
    address: PostalAddress | null;
    elsewhere: boolean;
  }>(
    ctx.tx,
    sql`select br.checkin_date::text as arrival, br.checkout_date::text as departure, p.timezone, p.address,
        p.id <> (select rt.property_id from room_type rt where rt.id = ${last.from.roomTypeId}) as elsewhere
      from booking_room br join booking b on b.id = br.booking_id join property p on p.id = b.property_id where br.id = ${last.bookingRoomId}`,
  );
  if (!now) return null;
  // the door's code has no place in this message, so it stays covered
  const guest = (await messaging.templateContext(bookingId, { covered: true }))?.guest;
  const language = guest?.language ?? null;
  const today = (await container()).clock.today(now.timezone).toString();
  const staying = now.arrival < today;
  return stayMovedMessage({
    firstName: guest?.first_name ?? "",
    language,
    place: last.to.title,
    from: last.soldAs,
    // a town alone leads nobody to the door
    address:
      now.elsewhere && now.address?.street?.trim()
        ? addressLine(now.address, guestLanguage(language))
        : null,
    arrivalDate: staying ? today : now.arrival,
    departureDate: now.departure,
    staying,
  });
}

/**
 * Puts the news of a move into the guest's conversation, where whoever asked finds it as their own
 * unsent text: they read it, change it and send it. What they had begun to write stays above it.
 */
export async function writeAboutMove(ctx: ActorCtx, bookingId: string): Promise<string> {
  const { crypto } = await container();
  const messaging = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, crypto);
  const threadId = await messaging.ensureThreadForBooking(bookingId);
  const news = await newsOfMove(ctx, messaging, bookingId);
  if (!news) return threadId;
  const begun = (await messaging.draftOf(threadId, ctx.userId))?.trimEnd();
  if (!begun?.includes(news))
    await messaging.saveDraft(threadId, ctx.userId, begun ? `${begun}\n\n${news}` : news);
  return threadId;
}
