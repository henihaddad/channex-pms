import { sql } from "drizzle-orm";

/**
 * The money of booking `b`, for every query that asks what a guest owes (spec 08 §8.9). It is
 * the same rule as core `bookingBalance`, and there is no other: a list, a report, an alert and a
 * payment link that each did their own sum would each name another figure.
 */
const LINES = sql`from folio_line l join folio f on f.id = l.folio_id where f.booking_id = b.id`;

/** Nights that the daily close has posted. */
export const ROOM_CHARGES = sql`coalesce((select sum(l.amount_minor) ${LINES} and l.kind = 'room'), 0)`;
/** Everything else on the bill: extras, taxes, fees, adjustments. */
export const OTHER_CHARGES = sql`coalesce((select sum(l.amount_minor) ${LINES} and l.kind <> 'room'), 0)`;
/**
 * What came in less what went back: a refund is a row of its own below zero. A channel's payout
 * pays for the nights it collected, never for what the guest owes here (core `paidOf`).
 */
export const PAID = sql`coalesce((select sum(pm.amount_minor) from payment pm join folio f on f.id = pm.folio_id where f.booking_id = b.id and pm.state in ('captured', 'refunded') and (b.payment_collect is distinct from 'ota' or pm.method not in ('ota_collected', 'virtual_card'))), 0)`;
/** What the guest still owes; below zero when we owe them. */
export const BOOKING_DUE = sql`((case when b.payment_collect = 'ota' then 0 when b.status = 'cancelled' then ${ROOM_CHARGES} else greatest(b.total_amount_minor, ${ROOM_CHARGES}) end) + ${OTHER_CHARGES} - ${PAID})`;
