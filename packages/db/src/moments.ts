import { sql, type SQL } from "drizzle-orm";

/**
 * When a stay (`booking b`) was made: what the channel says, and for one typed in here the moment
 * it was saved. A channel that is connected later brings its old bookings along, and those did
 * not happen today.
 */
export const MADE_AT = sql`coalesce((select min(r.inserted_at)::timestamptz from booking_revision r where r.booking_id = b.id), b.created_at)`;

/** When a cancelled stay (`booking b`) was cancelled: its last revision, or its last change here. */
export const CANCELLED_AT = sql`coalesce(b.last_revision_inserted_at::timestamptz, b.updated_at)`;

/**
 * The day on which something happened, where the listing (`property p`) is (spec 11 §11.5): a guest
 * in New York books on Monday evening, when the server has long turned to Tuesday.
 */
export const dayThere = (moment: SQL, zone: SQL = sql`p.timezone`): SQL =>
  sql`(${moment} at time zone ${zone})::date`;

/** Today where the listing (`property p`) is, by the clock the app goes by. */
export const todayThere = (nowIso: string, zone?: SQL): SQL =>
  dayThere(sql`${nowIso}::timestamptz`, zone);

/**
 * Something that happened on one of these days at the listing, the last one not included. The wider
 * range comes first because it can use an index of the column.
 */
export const onDaysThere = (moment: SQL, from: string, to: string, zone?: SQL): SQL =>
  sql`(${moment} >= ${from}::date - 1 and ${moment} < ${to}::date + 1
    and ${dayThere(moment, zone)} >= ${from}::date and ${dayThere(moment, zone)} < ${to}::date)`;
