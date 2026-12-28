import { PENDING_STATES, type Clock, type DomainEvent } from "@pms/core";
import { eventsNotFollowed, rawRows, sql, type Db } from "@pms/db";
import { FOLLOWERS } from "./followers.js";

/**
 * The net under the queue (spec 05 §5.4.4). A push or a booking event normally runs within seconds,
 * and is tried again when it fails. These two readers find what is still undone after that: a
 * worker that was killed, a queue that lost a job, an outage longer than its retries.
 */

/** A night younger than this is on its way. */
const PUSH_WITHIN = { minutes: 5 };
/** Longer than all attempts at one event together. */
const FOLLOW_WITHIN = { minutes: 15 };
/** A follower that fails for a whole day fails for a reason that asking again does not cure. */
const ASK_AGAIN_FOR = { hours: 24 };

const before = (clock: Clock, ago: { minutes?: number; hours?: number }): string =>
  clock.now().subtract(ago).toString();

/**
 * Listings with a night that waits to go to the channels for more than five minutes. A value the
 * channel refused waits for a person, a night that is over and a rate plan that is not on the
 * channel for nobody.
 */
export async function listingsLeftBehind(
  db: Db,
  clock: Clock,
): Promise<Array<{ orgId: string; propertyId: string }>> {
  const waits = sql`sync_state in (${sql.join(
    PENDING_STATES.map((s) => sql`${s}`),
    sql`, `,
  )}) and last_error is distinct from 'validation'
      and updated_at < ${before(clock, PUSH_WITHIN)}::timestamptz
      and date >= (${clock.now().toString()}::timestamptz at time zone p.timezone)::date`;
  const rows = await rawRows<{ org_id: string; id: string }>(
    db,
    sql`select p.org_id, p.id from property p
      where p.state in ('syncing', 'live') and p.archived_at is null
        and (exists (
            select 1 from availability_day where property_id = p.id and ${waits})
          or exists (
            select 1 from rate_day d where d.property_id = p.id and ${waits}
              and exists (
                select 1 from rate_plan rp where rp.id = d.rate_plan_id
                  and rp.archived_at is null and rp.channex_rate_plan_id is not null)))
      order by p.id`,
  );
  return rows.map((r) => ({ orgId: r.org_id, propertyId: r.id }));
}

/**
 * Booking events of the last day that somebody has not followed: the nights are still on sale, the
 * clean is not planned or the guest's payments are not agreed. Whoever has followed one already
 * passes over it.
 */
export function bookingEventsLeftBehind(db: Db, clock: Clock): Promise<DomainEvent[]> {
  return eventsNotFollowed(db, {
    type: "booking.revision_applied",
    consumers: Object.values(FOLLOWERS),
    publishedFrom: before(clock, ASK_AGAIN_FOR),
    publishedTo: before(clock, FOLLOW_WITHIN),
  });
}
