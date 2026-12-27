import type { DomainEvent, RevisionDiff } from "@pms/core";
import { asSystem, claimEvent, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { dateRuns, recomputeAvailability } from "../availability.js";

/**
 * Consumer of booking.revision_applied: recompute availability for the room types and dates
 * the diff touched (spec 05 §5.4.2) and queue an ARI push. The arithmetic is
 * `recomputeAvailability`, the same function blocks and holds go through: a booking on a type
 * with a blocked unit must not put that unit back on sale. Idempotent through processed_event;
 * coalesced through the ari.changed dedupe key.
 */
export async function deriveAvailability(
  db: Db,
  event: DomainEvent,
  log: Logger,
  nowMs: number,
): Promise<{ cells: number; overbooked: number }> {
  const payload = event.payload as { propertyId: string; diff: RevisionDiff };
  // unmapped nights have no room type: nothing to derive until someone maps them
  const byRoomType = new Map<string, string[]>();
  for (const n of [...payload.diff.nightsAdded, ...payload.diff.nightsRemoved])
    if (n.roomTypeId !== null)
      byRoomType.set(n.roomTypeId, [...(byRoomType.get(n.roomTypeId) ?? []), n.date]);
  if (byRoomType.size === 0) return { cells: 0, overbooked: 0 };
  return asSystem(db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "availability.derive", event.dedupeKey)))
      return { cells: 0, overbooked: 0 };
    let cells = 0;
    let overbooked = 0;
    for (const [roomTypeId, dates] of byRoomType)
      for (const run of dateRuns(dates)) {
        const r = await recomputeAvailability(
          tx,
          event.orgId,
          payload.propertyId,
          roomTypeId,
          run.from,
          run.to,
          nowMs,
          "booking",
        );
        cells += r.cells;
        overbooked += r.overbooked;
        for (const o of r.overbookings)
          log.error(
            {
              propertyId: payload.propertyId,
              roomTypeId: o.roomTypeId,
              date: o.date,
              overbookedBy: o.by,
            },
            "availability.overbooked",
          );
      }
    return { cells, overbooked };
  });
}
