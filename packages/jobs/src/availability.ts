import { computeAvailable, LocalDate } from "@pms/core";
import {
  activeHoldCounts,
  bookedNightsByRoomType,
  DrizzleAriStore,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";
import { queueAriPush } from "./ari-events.js";

export interface AvailabilityResult {
  cells: number;
  overbooked: number;
  /** The nights sold beyond what exists, for the log and the alert. */
  overbookings: Array<{ roomTypeId: string; date: string; by: number }>;
}

/**
 * INV-2 in one place: available = count − booked − out of order − blocks − holds − keep-back,
 * recomputed for a room type over a date range and queued for push. Every path that changes
 * what is sellable ends here: booking revisions, staff and direct bookings, holds, blocks,
 * unit status and unmapped-booking resolution.
 */
export async function recomputeAvailability(
  tx: Tx,
  orgId: string,
  propertyId: string,
  roomTypeId: string,
  dateFrom: string,
  dateTo: string,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  const none: AvailabilityResult = { cells: 0, overbooked: 0, overbookings: [] };
  const [rt] = await rawRows<{ count_of_rooms: number }>(
    tx,
    sql`select count_of_rooms from room_type where id = ${roomTypeId} and archived_at is null`,
  );
  if (!rt || dateTo < dateFrom) return none;
  const booked = await bookedNightsByRoomType(tx, propertyId, dateFrom, dateTo);
  const blocked = await new DrizzleOperationsRepository(tx, orgId).blockedCount(
    propertyId,
    roomTypeId,
    dateFrom,
    dateTo,
  );
  // BE-5: a live hold is a room we cannot sell twice while a guest types a card number
  const held = await activeHoldCounts(
    tx,
    propertyId,
    roomTypeId,
    dateFrom,
    dateTo,
    new Date(nowMs).toISOString(),
  );
  const cells: Array<{ roomTypeId: string; date: string; available: number }> = [];
  const overbookings: AvailabilityResult["overbookings"] = [];
  const last = LocalDate.parse(dateTo);
  for (let d = LocalDate.parse(dateFrom); !d.isAfter(last); d = d.plusDays(1)) {
    const date = d.toString();
    const r = computeAvailable({
      countOfRooms: rt.count_of_rooms,
      booked: booked.get(`${roomTypeId}|${date}`) ?? 0,
      outOfOrder: 0,
      blocks: (blocked.get(date) ?? 0) + (held.get(date) ?? 0),
      keepBack: 0,
    });
    if (r.overbookedBy > 0) overbookings.push({ roomTypeId, date, by: r.overbookedBy });
    cells.push({ roomTypeId, date, available: r.available });
  }
  await new DrizzleAriStore(tx).setAvailabilityMany(propertyId, orgId, cells, source);
  if (cells.length > 0) await queueAriPush(tx, orgId, propertyId, nowMs, source);
  return { cells: cells.length, overbooked: overbookings.length, overbookings };
}

/** Dates as runs of consecutive nights, so a stay moved by months is not recomputed in between. */
export function dateRuns(dates: Iterable<string>): Array<{ from: string; to: string }> {
  const sorted = [...new Set(dates)].sort();
  const out: Array<{ from: string; to: string }> = [];
  for (const date of sorted) {
    const run = out.at(-1);
    if (run && LocalDate.parse(run.to).plusDays(1).toString() === date) run.to = date;
    else out.push({ from: date, to: date });
  }
  return out;
}
