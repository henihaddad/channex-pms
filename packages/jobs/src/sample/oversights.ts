import type { LocalDate } from "@pms/core";
import { sql, type Tx } from "@pms/db";

/** Nobody has looked at this one for a while: its channel broke, its rules are off. */
export const NEGLECTED = "Tavira Old Town";
/** Sells well on Airbnb and Vrbo, and was never put on Booking.com. */
export const NOT_ON_BOOKING = "Foz Beach House";

const LONGER_STAYS_DAYS = 120;
/** A stretch of the coming season still at a price from the year before. */
const OLD_PRICES = { from: 45, to: 72, percent: 62 };
const CLOSED = { from: 14, nights: 4 };

/**
 * What a busy manager overlooks (spec 11 §11.8), so the opportunities page has something to find
 * on the first visit: a minimum stay that leaves gaps nobody can book, last winter's prices on
 * three weeks, and four nights closed for a reason nobody wrote down.
 */
export async function sampleOversights(
  tx: Tx,
  listing: { ratePlanId: string; roomTypeId: string },
  today: LocalDate,
): Promise<void> {
  const { ratePlanId, roomTypeId } = listing;
  const night = (n: number) => today.plusDays(n).toString();
  const write = (values: ReturnType<typeof sql>, nights: ReturnType<typeof sql>) =>
    tx.execute(sql`update rate_day set values = values || ${values}, synced_values = values || ${values}
      where rate_plan_id = ${ratePlanId} and ${nights}`);
  await write(sql`'{"minStay": 3}'::jsonb`, sql`date < ${night(LONGER_STAYS_DAYS)}`);
  await write(
    sql`jsonb_build_object('rate', (round((values->>'rate')::numeric * ${OLD_PRICES.percent} / 10000) * 100)::int)`,
    sql`date between ${night(OLD_PRICES.from)} and ${night(OLD_PRICES.to)}`,
  );
  // the first free stretch long enough, so no sold night is ever closed
  await write(
    sql`'{"stopSell": true}'::jsonb`,
    sql`date in (
      select first.date + k from (
        select a.date from availability_day a where a.room_type_id = ${roomTypeId} and a.date >= ${night(CLOSED.from)}
          and (select count(*) from availability_day b where b.room_type_id = a.room_type_id and b.available > 0
            and b.date between a.date - 1 and a.date + ${CLOSED.nights}::int) = ${CLOSED.nights}::int + 2
        order by a.date limit 1
      ) first cross join generate_series(0, ${CLOSED.nights}::int - 1) as k)`,
  );
}
