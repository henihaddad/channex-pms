import { sql } from "drizzle-orm";

/**
 * When the guest booked, of a `booking b`: the moment of its first revision, which Channex writes in
 * UTC without saying so. A booking that reached us late is stored with its latest revision only, and
 * then its own date is the earlier one (spec 05 §5.6, BK-11).
 */
export const BOOKED_AT = sql`least((select nullif(min(r.inserted_at), '') from booking_revision r where r.booking_id = b.id)::timestamp at time zone 'utc', b.created_at)`;

/** The same as text, the way an instant is written everywhere else. */
export const BOOKED_AT_ISO = sql`to_char(${BOOKED_AT} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
