import { cache } from "react";
import { asSystem, rawRows, sql } from "@pms/db";
import { container } from "./container";

/**
 * The counts on the Reservations tabs ("Requests · 2", "Needs a room · 1", "Extras · 1"): open
 * Airbnb requests, bookings that cannot be prepared until they have a room, and guests waiting
 * for a yes to something they want to add. Counts only, no PII.
 */
async function reservationBadgesUncached(
  orgId: string,
): Promise<{ requests: number; needsRoom: number; extras: number }> {
  try {
    const c = await container();
    const [r] = await asSystem(c.db.db, orgId, (tx) =>
      rawRows<{ requests: number; needs_room: number; extras: number }>(
        tx,
        sql`select
          (select count(*)::int from booking_request r where r.org_id = ${orgId} and r.state in ('open', 'deciding')) as requests,
          (select count(*)::int from booking b where b.org_id = ${orgId} and b.mapping_state <> 'mapped' and b.status <> 'cancelled') as needs_room,
          (select count(*)::int from stay_extra e where e.org_id = ${orgId} and e.state = 'requested') as extras`,
      ),
    );
    return { requests: r?.requests ?? 0, needsRoom: r?.needs_room ?? 0, extras: r?.extras ?? 0 };
  } catch {
    return { requests: 0, needsRoom: 0, extras: 0 };
  }
}

/** Once per request: the layout and the page share it (React `cache`). */
export const reservationBadges = cache(reservationBadgesUncached);
