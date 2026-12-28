import { and, eq, gte, sql } from "drizzle-orm";
import type { FreePlace } from "@pms/core";
import * as s from "../schema/index.js";
import type { StayPlacement } from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql } from "./absent.js";

/**
 * Nights a guest spent somewhere else before they were moved (spec 08 §8.4b), as one row per
 * stretch: `booking_room_id`, `property_id`, `room_type_id`, `"from"`, `"to"` (exclusive). They stay
 * on the old calendar, are cleaned up after there, and are paid to the owner there.
 */
export const SPENT_ELSEWHERE = sql`(
  select booking_room_id, property_id, room_type_id, min(date) as "from", max(date) + 1 as "to"
    from (select d.booking_room_id, d.property_id, d.room_type_id, d.date,
        d.date - (row_number() over (partition by d.booking_room_id, d.room_type_id order by d.date))::int as run
      from booking_room r join booking_room_day d on d.booking_room_id = r.id
      where r.here_since is not null and d.date < r.here_since) slept
    group by booking_room_id, property_id, room_type_id, run)`;

/** Writes down since when each room of a booking is where it is: after the last night elsewhere. */
export async function noteHereSince(tx: Tx, bookingId: string): Promise<void> {
  await tx.execute(sql`update booking_room br set here_since = (
      select max(d.date) + 1 from booking_room_day d where d.booking_room_id = br.id and d.room_type_id <> br.room_type_id)
    where br.booking_id = ${bookingId}`);
}

/** One room of a booking, and where it is now (spec 08 §8.4b). */
export interface MovableStay {
  bookingId: string;
  bookingRoomId: string;
  channexBookingId: string;
  lastRevisionId: string | null;
  status: string;
  /** Nobody came for this room. */
  absent: boolean;
  /** How many rooms the booking has: only a booking of one can change property. */
  rooms: number;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  city: string | null;
  timezone: string;
  roomTypeId: string | null;
  roomTypeTitle: string;
  ratePlanId: string | null;
  unitId: string | null;
  arrivalDate: string;
  departureDate: string;
  guests: number;
  /** What the guest pays for the room, by night. */
  days: Record<string, number>;
  currency: string;
  otaName: string;
  placement: StayPlacement | null;
}

/** `forUpdate` keeps the booking ours until the transaction ends. */
export async function stayToMove(
  tx: Tx,
  bookingId: string,
  opts: { bookingRoomId?: string | undefined; forUpdate?: boolean } = {},
): Promise<MovableStay | null> {
  if (opts.forUpdate)
    await tx.execute(sql`select id from booking where id = ${bookingId} for update`);
  const rows = await rawRows<MovableStay>(
    tx,
    sql`select b.id as "bookingId", br.id as "bookingRoomId", b.channex_booking_id as "channexBookingId", b.last_revision_id as "lastRevisionId", b.status, not ${comesSql()} as absent,
        (count(*) over ())::int as rooms, p.id as "propertyId", p.title as "propertyTitle", p.kind as "propertyKind", nullif(p.address ->> 'city', '') as city, p.timezone,
        br.room_type_id as "roomTypeId", coalesce(rt.title, '') as "roomTypeTitle", br.rate_plan_id as "ratePlanId", br.assigned_unit_id as "unitId",
        br.checkin_date::text as "arrivalDate", br.checkout_date::text as "departureDate",
        (coalesce((br.occupancy ->> 'adults')::int, 0) + coalesce((br.occupancy ->> 'children')::int, 0)) as guests,
        coalesce((select json_object_agg(d.date::text, d.amount_minor) from booking_room_day d where d.booking_room_id = br.id), '{}'::json) as days,
        b.currency, coalesce(b.ota_name, '') as "otaName", br.placement
      from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id left join room_type rt on rt.id = br.room_type_id
      where b.id = ${bookingId} order by br.checkin_date, br.id`,
  );
  return (
    (opts.bookingRoomId ? rows.find((r) => r.bookingRoomId === opts.bookingRoomId) : rows[0]) ??
    null
  );
}

/** Where somebody could be put: a room type in use, with its price and what it is sold on. */
export interface Place extends FreePlace {
  propertyKind: string;
  /** The plan a stay follows there when nobody picks one. */
  ratePlanId: string | null;
}

/**
 * Every place with its calendar over some nights. `left` is what the calendar says; before anybody
 * is put there it is counted again under the lock.
 */
export async function placesOver(
  tx: Tx,
  nights: { from: string; to: string },
  only?: { roomTypeId: string },
): Promise<Place[]> {
  const rows = await rawRows<Place & { priceMinor: string | number | null }>(
    tx,
    sql`select rt.id as "roomTypeId", rt.title as "roomTypeTitle", p.id as "propertyId", p.title as "propertyTitle", p.kind as "propertyKind",
        nullif(p.address ->> 'city', '') as city, rt.max_occupancy as "maxOccupancy", coalesce(a.left, 0) as left, p.currency, plan.id as "ratePlanId",
        (select sum((r.values ->> 'rate')::bigint) from rate_day r where r.rate_plan_id = plan.id and r.date >= ${nights.from} and r.date < ${nights.to}
          having count(*) filter (where r.values ->> 'rate' is not null) = ${nights.to}::date - ${nights.from}::date) as "priceMinor"
      from room_type rt join property p on p.id = rt.property_id
        left join lateral (select min(d.available)::int as left from availability_day d
          where d.room_type_id = rt.id and d.date >= ${nights.from} and d.date < ${nights.to} having count(*) = ${nights.to}::date - ${nights.from}::date) a on true
        left join lateral (select rp.id from rate_plan rp where rp.room_type_id = rt.id and rp.archived_at is null and not rp.direct_only
          order by (rp.parent_rate_plan_id is not null), rp.title, rp.id limit 1) plan on true
      where rt.archived_at is null and p.archived_at is null and p.state <> 'suspended' ${only ? sql`and rt.id = ${only.roomTypeId}` : sql``}`,
  );
  return rows.map((r) => ({
    ...r,
    priceMinor: r.priceMinor === null ? null : Number(r.priceMinor),
  }));
}

/** A unit of this type nobody sleeps in and nothing closes on these nights, by name. */
export async function freeUnit(
  tx: Tx,
  roomTypeId: string,
  nights: { from: string; to: string },
  o: { bookingRoomId?: string; prefer?: string | null } = {},
): Promise<string | null> {
  const [u] = await rawRows<{ id: string }>(
    tx,
    sql`select u.id from unit u where u.room_type_id = ${roomTypeId} and u.archived_at is null and u.status <> 'out_of_order'
        and not exists (select 1 from booking_room br join booking b on b.id = br.booking_id
          where br.assigned_unit_id = u.id and b.status <> 'cancelled' and ${comesSql()} and br.checkin_date < ${nights.to} and br.checkout_date > ${nights.from}
            ${o.bookingRoomId ? sql`and br.id <> ${o.bookingRoomId}` : sql``})
        and not exists (select 1 from unit_block k where k.unit_id = u.id and k.cancelled_at is null and k.reduces_availability
          and k.date_from < ${nights.to} and k.date_to > ${nights.from})
      order by (u.id = ${o.prefer ?? null}::uuid) desc nulls last, u.name, u.id limit 1`,
  );
  return u?.id ?? null;
}

/** Somebody else has the unit of room `r` on some of its nights. */
export const unitTakenSql = (r: string) => {
  const room = sql.raw(r);
  return sql`exists (select 1 from booking_room o join booking ob on ob.id = o.booking_id
    where o.assigned_unit_id = ${room}.assigned_unit_id and o.booking_id <> ${room}.booking_id and ob.status <> 'cancelled' and ${comesSql("o")}
      and o.checkin_date < ${room}.checkout_date and o.checkout_date > ${room}.checkin_date)`;
};

/**
 * A room of this booking whose unit is taken is up for assignment again: its dates ran into somebody
 * else's, or the unit was given away while nobody was expected.
 */
export async function leaveTakenUnits(tx: Tx, bookingId: string): Promise<void> {
  await tx.execute(sql`
    update booking_room r set assigned_unit_id = null
    where r.booking_id = ${bookingId} and r.assigned_unit_id is not null and ${comesSql("r")} and ${unitTakenSql("r")}`);
}

/** A unit somebody could be put in, and what stands in the way. */
export interface UnitChoice {
  id: string;
  name: string;
  /** Whose nights it has already. */
  bookingId: string | null;
  /** Closed on some of the nights, or out of order. */
  closed: boolean;
}

/** For each room of a booking, the units of its type over its nights, by name. */
export async function unitChoices(tx: Tx, bookingId: string): Promise<Map<string, UnitChoice[]>> {
  const rows = await rawRows<UnitChoice & { bookingRoomId: string }>(
    tx,
    sql`select br.id as "bookingRoomId", u.id, u.name,
        (select o.booking_id from booking_room o join booking b on b.id = o.booking_id
          where o.assigned_unit_id = u.id and o.id <> br.id and b.status <> 'cancelled' and ${comesSql("o")} and o.checkin_date < br.checkout_date and o.checkout_date > br.checkin_date
          order by o.checkin_date, o.id limit 1) as "bookingId",
        (u.status = 'out_of_order' or exists (select 1 from unit_block k where k.unit_id = u.id and k.cancelled_at is null and k.reduces_availability
          and k.date_from < br.checkout_date and k.date_to > br.checkin_date)) as closed
      from booking_room br join unit u on u.room_type_id = br.room_type_id
      where br.booking_id = ${bookingId} and u.archived_at is null order by br.id, u.name, u.id`,
  );
  const out = new Map<string, UnitChoice[]>();
  for (const { bookingRoomId, ...unit } of rows)
    out.set(bookingRoomId, [...(out.get(bookingRoomId) ?? []), unit]);
  return out;
}

export interface NewPlace {
  roomTypeId: string;
  propertyId: string;
  ratePlanId: string | null;
  unitId: string | null;
  /** What the channel booked, or null when this is it. */
  placement: StayPlacement | null;
}

/**
 * Puts a stay somewhere else, with everything that follows the guest: bill, conversation, and the
 * nights from `move.from` on. Nights already slept stay where they were slept.
 */
export async function writeMove(
  tx: Tx,
  orgId: string,
  stay: MovableStay,
  to: NewPlace,
  move: { id: string; from: string; blockId: string | null; by: string | null; at: string },
): Promise<void> {
  await tx
    .update(s.bookingRoom)
    .set({
      roomTypeId: to.roomTypeId,
      ratePlanId: to.ratePlanId,
      assignedUnitId: to.unitId,
      placement: to.placement,
    })
    .where(eq(s.bookingRoom.id, stay.bookingRoomId));
  await tx
    .update(s.bookingRoomDay)
    .set({ roomTypeId: to.roomTypeId, propertyId: to.propertyId })
    .where(
      and(
        eq(s.bookingRoomDay.bookingRoomId, stay.bookingRoomId),
        gte(s.bookingRoomDay.date, move.from),
      ),
    );
  await noteHereSince(tx, stay.bookingId);
  await tx
    .update(s.booking)
    .set({ propertyId: to.propertyId, updatedAt: sql`now()` })
    .where(eq(s.booking.id, stay.bookingId));
  if (to.propertyId !== stay.propertyId) {
    await tx
      .update(s.folio)
      .set({ propertyId: to.propertyId })
      .where(eq(s.folio.bookingId, stay.bookingId));
    await tx
      .update(s.messageThread)
      .set({ propertyId: to.propertyId })
      .where(eq(s.messageThread.bookingId, stay.bookingId));
  }
  await tx.insert(s.stayMove).values({
    id: move.id,
    orgId,
    bookingId: stay.bookingId,
    bookingRoomId: stay.bookingRoomId,
    fromRoomTypeId: stay.roomTypeId!,
    fromRatePlanId: stay.ratePlanId,
    fromUnitId: stay.unitId,
    toRoomTypeId: to.roomTypeId,
    blockId: move.blockId,
    movedBy: move.by,
    movedAt: move.at,
  });
}

export interface StayMoveRow {
  id: string;
  bookingRoomId: string;
  /** Where the channel still thinks the guest is; null once they are back there. */
  soldAs: string | null;
  from: { roomTypeId: string; ratePlanId: string | null; unitId: string | null; title: string };
  to: { roomTypeId: string; title: string };
  blockId: string | null;
  byName: string | null;
  at: string;
}

/** What happened to a booking's rooms, the latest first. */
export async function movesOf(tx: Tx, bookingId: string): Promise<StayMoveRow[]> {
  const rows = await rawRows<{
    id: string;
    room: string;
    from_type: string;
    from_plan: string | null;
    from_unit: string | null;
    from_title: string;
    to_type: string;
    to_title: string;
    block: string | null;
    by_name: string | null;
    sold_as: string | null;
    at: string;
  }>(
    tx,
    // a listing with one kind of room goes by its own name
    sql`with name as (select rt.id, case when p.kind = 'single_unit' then p.title else p.title || ' · ' || rt.title end as title
          from room_type rt join property p on p.id = rt.property_id)
      select m.id, m.booking_room_id as room, m.from_room_type_id as from_type, m.from_rate_plan_id as from_plan, m.from_unit_id as from_unit, f.title as from_title,
        m.to_room_type_id as to_type, t.title as to_title, m.block_id as block, u.name as by_name, sold.title as sold_as,
        to_char(m.moved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
      from stay_move m join name f on f.id = m.from_room_type_id join name t on t.id = m.to_room_type_id left join "user" u on u.id = m.moved_by
        left join booking_room br on br.id = m.booking_room_id and br.placement ->> 'channelRoomTypeId' <> br.room_type_id::text
        left join name sold on sold.id::text = br.placement ->> 'channelRoomTypeId'
      where m.booking_id = ${bookingId} order by m.moved_at desc, m.id desc`,
  );
  return rows.map((r) => ({
    id: r.id,
    bookingRoomId: r.room,
    from: {
      roomTypeId: r.from_type,
      ratePlanId: r.from_plan,
      unitId: r.from_unit,
      title: r.from_title,
    },
    to: { roomTypeId: r.to_type, title: r.to_title },
    blockId: r.block,
    soldAs: r.sold_as,
    byName: r.by_name,
    at: r.at,
  }));
}

/** When somebody of the team first wrote to the guest after `at`, or null: have they been told? */
export async function toldSince(tx: Tx, bookingId: string, at: string): Promise<string | null> {
  const [r] = await rawRows<{ at: string | null }>(
    tx,
    sql`select to_char(min(m.sent_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at from message m join message_thread t on t.id = m.thread_id
      where t.booking_id = ${bookingId} and m.kind = 'guest_message' and m.direction = 'outbound' and m.author_type = 'staff' and m.sent_at > ${at}`,
  );
  return r?.at ?? null;
}
