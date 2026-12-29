import { sql, type SQL } from "drizzle-orm";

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
/** Some of what the nights of booking `b` cost is unpaid, not only what was charged on top of them. */
export const PRICE_OPEN = sql`(${OWED} > ${OTHER_CHARGES})`;
/** The guest of booking `b` has paid us more than the stay costs now, and has that to come. */
export const IN_CREDIT = sql`(b.payment_collect is distinct from 'ota' and ${OWED} < 0
  and exists (select 1 from payment x join folio f on f.id = x.folio_id where f.booking_id = b.id and x.amount_minor > 0))`;
const asked = (when: SQL) =>
  sql`coalesce((select sum(ps.amount_minor) from payment_schedule ps where ps.booking_id = b.id and ps.state = 'scheduled' and ps.due_on ${when}), 0)`;
/**
 * What the guest of booking `b` should have paid by this day (spec 11 §11.5b): the amounts whose day
 * has come and, from the day they arrive or once they cancelled, all that is left of the bill except
 * what somebody asked for by a later day.
 */
export const owedNow = (today: string) =>
  sql`(case when b.arrival_date <= ${today}::date or b.status = 'cancelled' then greatest(${OWED} - ${asked(sql`> ${today}::date`)}, 0)
    when ${asked(sql`<= ${today}::date`)} > 0 then greatest(least(${OWED}, ${asked(sql`<= ${today}::date`)}), 0) else 0 end)`;
/** Everything the stay of booking `b` costs its guest, whoever collects it: core's `stayTotalMinor`. */
export const STAY_TOTAL = sql`(case when b.status = 'cancelled' then b.total_amount_minor else greatest(b.total_amount_minor, ${ROOM_CHARGES}) + ${OTHER_CHARGES} end)`;
