import { sql } from "drizzle-orm";

/**
 * What a row of `payment` adds to the money in hand, for a query over it: core's `moneyIn`,
 * once more in SQL. A refund is a row of its own with a negative amount and counts from the moment
 * it is decided; one the processor would not do counts for nothing, like a payment that was only
 * marked refunded.
 */
export const moneyInSql = (alias: "p" | "pm" = "p") => {
  const a = sql.raw(alias);
  return sql`(case ${a}.state when 'captured' then ${a}.amount_minor when 'failed' then 0 else least(${a}.amount_minor, 0) end)`;
};

// The money of booking `b`, one definition for the reservation list, its "Balance due" view and
// the Financials pages; core's `bookingBalance` says the same of one booking.
export const ROOM_CHARGES = sql`coalesce((select sum(l.amount_minor) from folio_line l join folio f on f.id = l.folio_id where f.booking_id = b.id and l.kind = 'room'), 0)`;
export const OTHER_CHARGES = sql`coalesce((select sum(l.amount_minor) from folio_line l join folio f on f.id = l.folio_id where f.booking_id = b.id and l.kind <> 'room'), 0)`;
export const PAID = sql`coalesce((select sum(${moneyInSql("pm")}) from payment pm join folio f on f.id = pm.folio_id where f.booking_id = b.id), 0)`;
/** What the guest of booking `b` still has to pay, the whole stay counted from the day it is booked. */
export const OWED = sql`((case when b.payment_collect = 'ota' then 0 when b.status = 'cancelled' then ${ROOM_CHARGES} else greatest(b.total_amount_minor, ${ROOM_CHARGES}) end) + ${OTHER_CHARGES} - ${PAID})`;
/** Bookings whose guest owes money by now: they have arrived, or cancelled and left a fee. */
export const owesBy = (today: string) =>
  sql`((b.arrival_date <= ${today}::date or b.status = 'cancelled') and ${OWED} > 0)`;
