import type { DomainEvent, RevisionDiff } from "@pms/core";
import { asSystem, claimEvent, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { recomputeAvailability } from "../availability.js";

/**
 * Consumer of booking.revision_applied: works out availability again for the room types and
 * nights the diff touched (spec 05 §5.4.2) and queues an ARI push. Closed nights and holds
 * count as everywhere else: a cancelled booking does not open a night the owner stays.
 * Idempotent through processed_event; the push that follows takes everything that waits.
 */
export async function deriveAvailability(
  db: Db,
  event: DomainEvent,
  log: Logger,
  nowMs: number,
): Promise<{ cells: number; overbooked: number }> {
  const payload = event.payload as { propertyId: string; diff: RevisionDiff };
  /** Room type to the first and last night touched. */
  const ranges = new Map<string, { from: string; to: string }>();
  for (const n of [...payload.diff.nightsAdded, ...payload.diff.nightsRemoved]) {
    if (n.roomTypeId === null) continue; // not mapped yet: nothing to work out
    const r = ranges.get(n.roomTypeId);
    if (!r) ranges.set(n.roomTypeId, { from: n.date, to: n.date });
    else if (n.date < r.from) r.from = n.date;
    else if (n.date > r.to) r.to = n.date;
  }
  if (ranges.size === 0) return { cells: 0, overbooked: 0 };
  return asSystem(db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "availability.derive", event.dedupeKey)))
      return { cells: 0, overbooked: 0 };
    const total = { cells: 0, overbooked: 0 };
    for (const [roomTypeId, { from, to }] of ranges) {
      const r = await recomputeAvailability(
        tx,
        event.orgId,
        payload.propertyId,
        roomTypeId,
        from,
        to,
        nowMs,
        "booking",
      );
      total.cells += r.cells;
      total.overbooked += r.overbooked;
      if (r.overbooked > 0)
        log.error(
          { propertyId: payload.propertyId, roomTypeId, from, to, nights: r.overbooked },
          "availability.overbooked",
        );
    }
    return total;
  });
}
