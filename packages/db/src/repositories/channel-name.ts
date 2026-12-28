import { sql, type SQL } from "drizzle-orm";

/** The letters of a channel's name: "BookingCom" and "Booking.com" are one channel. */
export const letters = (name: SQL): SQL => sql`regexp_replace(lower(${name}), '[^a-z]', '', 'g')`;

/**
 * Whether a booking (`b`) came through a connection (`c`). Channex names the channel of a booking in
 * several ways ("Booking.com", "BookingCom", "A-Expedia", docs: bookings-collection), and its adapter
 * in one.
 */
export const CAME_THROUGH = sql`${letters(sql`b.ota_name`)} like '%' || ${letters(sql`c.adapter_code`)} || '%'`;
