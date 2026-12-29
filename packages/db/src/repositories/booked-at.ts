import { sql, type SQL } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { CAME_THROUGH } from "./channel-name.js";

/** Channex writes its times in UTC and without a zone. */
export const utc = (column: SQL): SQL => sql`(nullif(${column}, '')::timestamp at time zone 'UTC')`;

/**
 * When the guest booked, of a `booking b`: the moment of its first revision, which Channex writes in
 * UTC without saying so. A booking that reached us late is stored with its latest revision only, and
 * then its own date is the earlier one (spec 05 §5.6, BK-11).
 */
export const BOOKED_AT = sql`least((select nullif(min(r.inserted_at), '') from booking_revision r where r.booking_id = b.id)::timestamp at time zone 'utc', b.created_at)`;

/** The same as text, the way an instant is written everywhere else. */
export const BOOKED_AT_ISO = sql`to_char(${BOOKED_AT} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Four of one channel within ten minutes did not book that minute: the channel was just connected. */
const AT_ONCE = 4;

/** Another booking `x` of the same channel at the same place that came in the same minutes as `b`. */
const ALONGSIDE = (booked: SQL): SQL =>
  sql`x.property_id = b.property_id and x.ota_name = b.ota_name and x.arrival_date >= ${booked}::date - 1
    and ${utc(sql`x.last_revision_inserted_at`)} between ${booked} - interval '5 minutes' and ${booked} + interval '5 minutes'`;

/**
 * Booking `b`, whose guest booked at `booked`, came along with its place `p` or with its channel: it
 * was there before the place was, it came when the channel was asked for the reservations it had
 * (CH-11), or with so many others that nobody can have booked it that minute.
 */
export const cameAlong = (booked: SQL): SQL =>
  sql`coalesce(b.ota_name <> '' and (${booked} < p.created_at
    or exists (select 1 from channel_connection c where c.property_id = b.property_id and c.earlier_state = 'asked' and ${CAME_THROUGH}
      and ${booked} between c.earlier_at - interval '1 minute' and c.earlier_at + interval '2 hours')
    or (select count(*) from booking x where ${ALONGSIDE(booked)}) >= ${AT_ONCE}), false)`;

/** Whether nobody booked this at the moment it came in, and the others that came along with it. */
export async function cameWith(
  tx: Tx,
  bookingId: string,
): Promise<{ along: boolean; others: string[] }> {
  const [r] = await rawRows<{ along: boolean; others: string[] | null }>(
    tx,
    sql`select ${cameAlong(sql`booked.at`)} as along,
          (select array_agg(x.id::text) from booking x where ${ALONGSIDE(sql`booked.at`)} and x.id <> b.id) as others
        from booking b join property p on p.id = b.property_id cross join lateral (select ${BOOKED_AT} as at) booked where b.id = ${bookingId}`,
  );
  return { along: r?.along ?? false, others: r?.others ?? [] };
}
