import { DIRECT_SOURCES, OTA_CHANNELS, OWN_CHANNELS, USUAL_COMMISSION } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";

/** The letters of a channel's name: "BookingCom" and "Booking.com" are one channel. */
export const letters = (name: SQL): SQL => sql`regexp_replace(lower(${name}), '[^a-z]', '', 'g')`;

/**
 * Whether a booking (`b`) came through a connection (`c`). Channex names the channel of a booking in
 * several ways ("Booking.com", "BookingCom", "A-Expedia", docs: bookings-collection), and its adapter
 * in one.
 */
export const CAME_THROUGH = sql`${letters(sql`b.ota_name`)} like '%' || ${letters(sql`c.adapter_code`)} || '%'`;

/** A word of core as the statement writes it: plain letters, so nothing in it needs a parameter. */
const quoted = (word: string): SQL => {
  if (!/^[a-z0-9_-]*$/.test(word)) throw new Error(`not a plain word: ${word}`);
  return sql.raw(`'${word}'`);
};

/** Core's `soldHere` for the database: a booking `b` this system sold itself. */
export const SOLD_HERE = sql`coalesce(b.ota_name, '') in (${sql.join(DIRECT_SOURCES.map(quoted), sql`, `)})`;

/**
 * The channel a booking came from, as the figures keep it: core's `providerCode` for the database, so
 * that a report, a statement and a page never put one booking under two channels. A test holds the two
 * against each other with every channel Channex knows.
 */
export function providerCodeSql(name: SQL): SQL {
  const plain = sql`regexp_replace(lower(coalesce(${name}, '')), '[^a-z0-9]', '', 'g')`;
  const own = sql.join(OWN_CHANNELS.map(quoted), sql`, `);
  return sql`case
    when ${plain} = '' and btrim(${name}, E' \\t\\r\\n') <> '' then btrim(${name}, E' \\t\\r\\n')
    when ${plain} in (${own}) then 'direct'
    when ${plain} = 'booking' or ${plain} like '%bookingcom%' then 'booking_com'
    when ${plain} like '%airbnb%' then 'airbnb'
    when ${plain} like '%vrbo%' or ${plain} like '%homeaway%' then 'vrbo'
    when ${plain} like '%expedia%' or ${plain} like '%hotelscom%' then 'expedia'
    else btrim(regexp_replace(lower(${name}), '[^a-z0-9]+', '_', 'g'), '_') end`;
}

/** Core's `usualCommissionBps` for the database: what a channel usually keeps, by the day of booking. */
export function usualCommissionSql(channel: SQL, bookedOn: SQL): SQL {
  const rates = OTA_CHANNELS.map((c) => {
    const steps = USUAL_COMMISSION[c].map((r) =>
      r.from === null
        ? sql`else ${sql.raw(String(r.bps))}`
        : sql`when ${bookedOn} >= date ${quoted(r.from)} then ${sql.raw(String(r.bps))}`,
    );
    // a `case` needs a condition, and most channels have had one rate all along
    return steps.length === 1
      ? sql`when ${quoted(c)} then ${sql.raw(String(USUAL_COMMISSION[c][0]!.bps))}`
      : sql`when ${quoted(c)} then case ${sql.join(steps, sql` `)} end`;
  });
  return sql`(case ${channel} ${sql.join(rates, sql` `)} else 0 end)`;
}
