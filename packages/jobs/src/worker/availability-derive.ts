import type { DomainEvent, RevisionDiff } from "@pms/core";
import { byText } from "@pms/core";
import { asSystem, claimEvent, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { recomputeAvailability } from "../availability.js";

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
  const payload = event.payload as { propertyId: string; diff: RevisionDiff };
  const touched = new Map<string, Set<string>>();
  for (const n of [...payload.diff.nightsAdded, ...payload.diff.nightsRemoved])
    if (n.roomTypeId !== null)
      touched.set(n.roomTypeId, (touched.get(n.roomTypeId) ?? new Set()).add(n.date));
  const total = { cells: 0, overbooked: 0 };
  if (touched.size === 0) return total;
  return asSystem(db, event.orgId, async (tx) => {
    if (!(await claimEvent(tx, event.orgId, "availability.derive", event.dedupeKey))) return total;
    for (const [roomTypeId, dates] of touched) {
      const sorted = [...dates].sort(byText);
      // an unmapped or unknown room type counts nothing
      const r = await recomputeAvailability(
        tx,
        event.orgId,
        payload.propertyId,
        roomTypeId,
        sorted[0]!,
        sorted.at(-1)!,
        nowMs,
        "booking",
        dates,
      );
      for (const n of r.nights)
        if (n.overbookedBy > 0)
          log.error(
            {
              propertyId: payload.propertyId,
              roomTypeId,
              date: n.date,
              overbookedBy: n.overbookedBy,
            },
            "availability.overbooked",
          );
      total.cells += r.cells;
      total.overbooked += r.overbooked;
    }
    return total;
  });
}
