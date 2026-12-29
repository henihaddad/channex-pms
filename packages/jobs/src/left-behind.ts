import type { Clock, DomainEvent } from "@pms/core";
import { eventsNotFollowed, type Db } from "@pms/db";
import { FOLLOWERS } from "./followers.js";

/**
 * An event is normally followed within seconds. After this it is asked for again, whether or not the
 * queue still tries: whoever has followed it already passes over it.
 */
const FOLLOWED_WITHIN = { minutes: 15 };
/** A follower that fails for a whole day fails for a reason that asking again does not cure. */
const ASK_AGAIN_FOR = { hours: 24 };

/**
 * The net under the queue for bookings, as `ari.sweep` is for prices (spec 04 §4.5): events of the
 * last day that somebody has not followed, because a worker was killed, a queue lost a job or an
 * outage lasted longer than its tries. The nights are still on sale then, the clean is not planned,
 * or the door code is not made.
 */
export async function bookingEventsLeftBehind(db: Db, clock: Clock): Promise<DomainEvent[]> {
  const before = (ago: { minutes?: number; hours?: number }): string =>
    clock.now().subtract(ago).toString();
  const left: DomainEvent[] = [];
  for (const [type, followers] of Object.entries(FOLLOWERS))
    left.push(
      ...(await eventsNotFollowed(db, {
        type,
        consumers: Object.values(followers),
        publishedFrom: before(ASK_AGAIN_FOR),
        publishedTo: before(FOLLOWED_WITHIN),
      })),
    );
  return left;
}
