import type { DomainEvent, RevisionDiff } from "@pms/core";
import { asSystem, claimEvent, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { recomputeNights } from "../availability.js";
import { FOLLOWERS } from "../followers.js";

/**
 * Consumer of booking.revision_applied: recompute availability for the room types and dates
 * the diff touched (spec 05 §5.4.2) and queue an ARI push. The arithmetic is
 * `recomputeAvailability`, the same function blocks and holds go through: a booking on a type
 * with a blocked unit must not put that unit back on sale. Idempotent through processed_event;
 * several bookings that arrive together share one push (`queueAriPush`).
 */
export async function deriveAvailability(
  db: Db,
  event: DomainEvent,
  log: Logger,
  nowMs: number,
): Promise<{ cells: number; overbooked: number }> {
  const { propertyId, diff } = event.payload as { propertyId: string; diff: RevisionDiff };
  return asSystem(db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, FOLLOWERS.availability, event.dedupeKey)))
      return { cells: 0, overbooked: 0 };
    const r = await recomputeNights(
      tx,
      event.orgId,
      [...diff.nightsAdded, ...diff.nightsRemoved],
      nowMs,
      "booking",
    );
    for (const o of r.overbookings)
      log.error(
        { propertyId, roomTypeId: o.roomTypeId, date: o.date, overbookedBy: o.by },
        "availability.overbooked",
      );
    return { cells: r.cells, overbooked: r.overbooked };
  });
}
