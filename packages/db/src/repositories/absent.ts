import { sql, type SQL } from "drizzle-orm";

/**
 * A guest who never came (spec 08 §8.4, RES-10) sleeps nowhere and earns nobody a night. It is noted
 * room by room; the nights stay as they were booked, because the bill is worked out from them. So
 * whatever adds up nights that were sold asks one of these two as well.
 */

/** Room `br` of a booking is waited for, or was used. */
export const comesSql = (br = "br"): SQL =>
  sql`not exists (select 1 from stay_state ns where ns.booking_room_id = ${sql.raw(br)}.id and ns.state = 'no_show')`;

/** Nobody came for any room of booking `b`. */
export const nobodyCameSql = (b = "b"): SQL => {
  const at = sql.raw(b);
  // almost every booking is done with the first look, which is at an index
  return sql`(exists (select 1 from stay_state ns where ns.booking_id = ${at}.id and ns.state = 'no_show')
    and not exists (select 1 from booking_room nr where nr.booking_id = ${at}.id and ${comesSql("nr")}))`;
};
