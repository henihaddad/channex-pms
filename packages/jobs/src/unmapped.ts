import { channelTitle, type Clock, type DomainEvent } from "@pms/core";
import { asSystem, rawRows, sql, type Db } from "@pms/db";
import { notifyTeam } from "./notifications.js";

/**
 * Consumer of `booking.unmapped` (spec 05 §5.7): a channel sent a booking for a room it does not
 * know here. The booking is kept, but it takes no room, so its nights stay open for the next guest
 * on every channel until somebody gives it one. That cannot wait until somebody looks at the page.
 */
export async function tellOfUnmappedBooking(
  deps: { db: Db; clock: Clock },
  event: DomainEvent,
): Promise<boolean> {
  const { bookingId } = event.payload as { bookingId: string };
  return asSystem(deps.db, event.orgId, async (tx) => {
    const [b] = await rawRows<{
      property: string;
      channel: string | null;
      from: string;
      to: string;
    }>(
      tx,
      // one that was given a room in the meantime, or was cancelled, is nobody's problem any more
      sql`select property_id as property, ota_name as channel, arrival_date::text as "from", departure_date::text as "to"
          from booking where id = ${bookingId} and mapping_state <> 'mapped' and status <> 'cancelled'`,
    );
    if (!b) return false;
    await notifyTeam(tx, event.orgId, deps.clock.now().toString(), {
      kind: "booking_unmapped",
      to: null,
      propertyId: b.property,
      params: { channel: channelTitle(b.channel), from: b.from, to: b.to },
      path: "/reservations/unmapped",
      dedupeKey: bookingId,
    });
    return true;
  });
}
