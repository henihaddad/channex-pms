import { sql, type SQL } from "drizzle-orm";

/**
 * When a cancelled stay (`booking b`) was cancelled: its last revision, which Channex writes in UTC
 * without saying so, or its last change here. When it was made is `BOOKED_AT`.
 */
export const CANCELLED_AT = sql`coalesce(nullif(b.last_revision_inserted_at, '')::timestamp at time zone 'utc', b.updated_at)`;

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
