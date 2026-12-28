import { cache } from "react";
import { asSystem, rawRows, sql, todayThere } from "@pms/db";
import { container } from "./container";

export interface ReservationBadges {
  /** Open Airbnb requests. */
  requests: number;
  /** Bookings that cannot be prepared until they have a room. */
  needsRoom: number;
  /** Guests waiting for a yes to something they want to add. */
  extras: number;
  /** Double bookings nobody has looked at. */
  booked2: number;
  /** Something is left on the page about double bookings, if only a home still kept free. */
  hasDoubles: boolean;
}

const NONE: ReservationBadges = {
  requests: 0,
  needsRoom: 0,
  extras: 0,
  booked2: 0,
  hasDoubles: false,
};

/** The counts on the Reservations tabs ("Requests · 2", "Needs a room · 1"). No PII. */
async function reservationBadgesUncached(orgId: string): Promise<ReservationBadges> {
  try {
    const c = await container();
    const [r] = await asSystem(c.db.db, orgId, (tx) =>
      rawRows<ReservationBadges>(
        tx,
        sql`select
          (select count(*)::int from booking_request r where r.org_id = ${orgId} and r.state in ('open', 'deciding')) as requests,
          (select count(*)::int from booking b where b.org_id = ${orgId} and b.mapping_state <> 'mapped' and b.status <> 'cancelled') as "needsRoom",
          (select count(*)::int from stay_extra e where e.org_id = ${orgId} and e.state = 'requested') as extras,
          (select count(distinct a.key)::int from alert a where a.org_id = ${orgId} and a.type = 'double_booking' and a.state = 'open') as booked2,
          (exists (select 1 from alert a where a.org_id = ${orgId} and a.type = 'double_booking' and a.state in ('open', 'acknowledged'))
            or exists (select 1 from unit_block k join property p on p.id = k.property_id where k.org_id = ${orgId} and k.reason = 'rebooking'
              and k.cancelled_at is null and k.date_to > ${todayThere(c.clock.now().toString())})) as "hasDoubles"`,
      ),
    );
    return r ?? NONE;
  } catch {
    return NONE;
  }
}

/** Once per request: the layout and the page share it (React `cache`). */
export const reservationBadges = cache((orgId: string | null) =>
  orgId ? reservationBadgesUncached(orgId) : Promise.resolve(NONE),
);
