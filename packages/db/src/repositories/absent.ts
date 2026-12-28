import { sql } from "drizzle-orm";

/**
 * A guest who never came (spec 08 §8.10) sleeps nowhere, needs no key and leaves nothing to clean.
 * Every list of who comes, stays and leaves is built with one of these two. What only counts nights
 * needs neither: those of a no-show are not `confirmed`.
 */

/** Room `br` of a booking is waited for, or was used. */
export const comesSql = (br = "br") =>
  sql`not exists (select 1 from stay_state ns where ns.booking_room_id = ${sql.raw(br)}.id and ns.state = 'no_show')`;

/** Nobody came for any room of booking `b`. */
export const nobodyCameSql = (b = "b") => {
  const at = sql.raw(b);
  // almost every booking is done with the first look, which is at an index
  return sql`(exists (select 1 from stay_state ns where ns.booking_id = ${at}.id and ns.state = 'no_show')
    and not exists (select 1 from booking_room nr where nr.booking_id = ${at}.id and ${comesSql("nr")}))`;
};
