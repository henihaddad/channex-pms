import type { DomainEvent, RevisionDiff } from "@pms/core";
import { asSystem, claimEvent, DrizzleAriStore, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { recomputeNights } from "../availability.js";
import { FOLLOWERS } from "../followers.js";

/**
 * Consumer of booking.revision_applied: recompute availability for the room
 * types and dates the diff touched (spec 05 §5.4.2) and queue an ARI push.
 * Idempotent through processed_event; several revisions waiting together share one push.
 */
export async function deriveAvailability(
  db: Db,
  event: DomainEvent,
  log: Logger,
  nowMs: number,
): Promise<{ cells: number; overbooked: number }> {
  const { propertyId, diff } = event.payload as { propertyId: string; diff: RevisionDiff };
  return asSystem(db, event.orgId, async (tx) => {
    const follower = FOLLOWERS["booking.revision_applied"].availability;
    if (!(await claimEvent(tx, event.orgId, follower, event.dedupeKey)))
      return { cells: 0, overbooked: 0 };
    const { cells, overbooked, overbookings } = await recomputeNights(
      tx,
      event.orgId,
      [...diff.nightsAdded, ...diff.nightsRemoved],
      nowMs,
      "booking",
    );
    // the push that goes out with the rooms takes these along
    await new DrizzleAriStore(tx).wereFull(propertyId, diff.nightsAdded);
    for (const { roomTypeId, date, by } of overbookings)
      log.error({ propertyId, roomTypeId, date, overbookedBy: by }, "availability.overbooked");
    return { cells, overbooked };
  });
}
