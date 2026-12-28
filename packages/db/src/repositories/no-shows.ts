import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { leaveTakenUnits } from "./moves.js";

/** The rooms of a booking nobody came for (spec 08 §8.10). */
export async function absentRooms(tx: Tx, bookingId: string): Promise<Set<string>> {
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`select booking_room_id as id from stay_state where booking_id = ${bookingId} and state = 'no_show'`,
  );
  return new Set(rows.map((r) => r.id));
}

/** One room of a booking, with its nights and where each of them is slept. */
export interface StayRoom {
  bookingId: string;
  bookingRoomId: string;
  lastRevisionId: string | null;
  propertyId: string;
  timezone: string;
  status: string;
  state: "expected" | "checked_in" | "checked_out" | "no_show";
  arrivalDate: string;
  departureDate: string;
  unitId: string | null;
  nights: Array<{ propertyId: string; roomTypeId: string | null; date: string }>;
}

/** `forUpdate` keeps the booking ours until the transaction ends. */
export async function stayRoom(
  tx: Tx,
  room: { bookingId: string; bookingRoomId: string },
  opts: { forUpdate?: boolean } = {},
): Promise<StayRoom | null> {
  if (opts.forUpdate)
    await tx.execute(sql`select id from booking where id = ${room.bookingId} for update`);
  const [found] = await rawRows<StayRoom>(
    tx,
    sql`select b.id as "bookingId", br.id as "bookingRoomId", b.last_revision_id as "lastRevisionId", b.property_id as "propertyId", p.timezone, b.status,
          coalesce((select ss.state from stay_state ss where ss.booking_room_id = br.id), 'expected') as state,
          br.checkin_date::text as "arrivalDate", br.checkout_date::text as "departureDate", br.assigned_unit_id as "unitId",
          coalesce((select json_agg(json_build_object('propertyId', d.property_id, 'roomTypeId', d.room_type_id, 'date', d.date) order by d.date)
            from booking_room_day d where d.booking_room_id = br.id), '[]'::json) as nights
        from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id
        where b.id = ${room.bookingId} and br.id = ${room.bookingRoomId}`,
  );
  return found ?? null;
}

/**
 * Marks a room as a no-show, or as expected after all. The state of the room and of its nights is
 * written here and nowhere else, so the two always say the same. The caller holds the booking.
 */
export async function writeAbsence(
  tx: Tx,
  orgId: string,
  i: { bookingId: string; bookingRoomId: string; absent: boolean; by: string | null; at: string },
): Promise<void> {
  if (i.absent)
    await tx.execute(sql`
      insert into stay_state (org_id, booking_room_id, booking_id, state, no_show_reason, no_show_at, updated_by, updated_at)
      values (${orgId}, ${i.bookingRoomId}, ${i.bookingId}, 'no_show', 'did not arrive', ${i.at}, ${i.by}, ${i.at})
      on conflict (booking_room_id) do update set state = excluded.state, no_show_reason = excluded.no_show_reason,
        no_show_at = excluded.no_show_at, expected_again_at = null, updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  else
    await tx.execute(sql`
      update stay_state set state = 'expected', no_show_reason = null, expected_again_at = ${i.at}, updated_by = ${i.by}, updated_at = ${i.at}
      where booking_room_id = ${i.bookingRoomId} and state = 'no_show'`);
  const [from, to] = i.absent ? ["confirmed", "no_show"] : ["no_show", "confirmed"];
  await tx.execute(
    sql`update booking_room_day set status = ${to} where booking_room_id = ${i.bookingRoomId} and status = ${from}`,
  );
  if (!i.absent) await leaveTakenUnits(tx, i.bookingId);
}
