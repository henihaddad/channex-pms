import { LocalDate, sharedAvailability, type SharedNight, byText } from "@pms/core";
import {
  DrizzleAriStore,
  inventoryUse,
  lastNightOf,
  loadFamily,
  lockInventory,
  typesOn,
  type InventoryFamily,
  type Tx,
  type UseWithout,
} from "@pms/db";
import { queueAriPush } from "./ari-events.js";
import { watchDoubleBookings } from "./double-bookings.js";

export interface AvailabilityResult {
  cells: number;
  overbooked: number;
  /** The nights sold beyond what exists, for the log and the alert. */
  overbookings: Array<{ roomTypeId: string; date: string; by: number }>;
}

/** Every night from the first to the last, both included. */
function nights(first: string, last: string): string[] {
  const out: string[] = [];
  const end = LocalDate.parse(last);
  for (let d = LocalDate.parse(first); !d.isAfter(end); d = d.plusDays(1)) out.push(d.toString());
  return out;
}

/** INV-2 for a family, counted from what is booked, held and closed now. */
async function countNow(
  tx: Tx,
  family: InventoryFamily,
  dates: readonly string[],
  nowIso: string,
  without: UseWithout = {},
): Promise<Map<string, Map<string, SharedNight>>> {
  if (dates.length === 0) return new Map();
  const use = await inventoryUse(tx, family, dates[0]!, dates.at(-1)!, nowIso, without);
  return new Map(
    dates.map((date) => [date, sharedAvailability(typesOn(family, use, date), family.parts)]),
  );
}

/**
 * INV-2 in one place: available = count − booked − out of order − blocks − holds, recomputed for a
 * room type over a date range and queued for push. Every path that changes what is sellable ends
 * here: booking revisions, staff and direct bookings, holds, blocks, unit status, room counts and
 * unmapped-booking resolution. Whatever shares rooms with the type is recomputed with it (spec 06
 * §6.2a), and the rooms are ours until the transaction ends, so nobody counts at the same time. A
 * night sold twice is raised here too, whoever caused it (§6.2b).
 */
export async function recomputeAvailability(
  tx: Tx,
  orgId: string,
  roomTypeId: string,
  dateFrom: string,
  dateTo: string,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  if (dateTo < dateFrom) return { cells: 0, overbooked: 0, overbookings: [] };
  await lockInventory(tx, [roomTypeId]);
  const family = await loadFamily(tx, roomTypeId);
  const result = await recount(tx, orgId, family, dateFrom, dateTo, nowMs, source, [roomTypeId]);
  await watchDoubleBookings(tx, orgId, nowMs, result.overbooked > 0);
  return result;
}

/** The count itself, for a family whose rooms are ours. `touched` types are written regardless. */
async function recount(
  tx: Tx,
  orgId: string,
  family: InventoryFamily,
  dateFrom: string,
  dateTo: string,
  nowMs: number,
  source: string,
  touched: readonly string[] = [],
): Promise<AvailabilityResult> {
  const result: AvailabilityResult = { cells: 0, overbooked: 0, overbookings: [] };
  const byDate = await countNow(
    tx,
    family,
    nights(dateFrom, dateTo),
    new Date(nowMs).toISOString(),
  );
  const store = new DrizzleAriStore(tx);
  const changed = new Set<string>();
  for (const type of family.members) {
    const cells = [...byDate].map(([date, free]) => {
      const { available, taken, overbookedBy } = free.get(type.id)!;
      if (overbookedBy > 0)
        result.overbookings.push({ roomTypeId: type.id, date, by: overbookedBy });
      return { roomTypeId: type.id, date, available, taken, overbooked: overbookedBy };
    });
    if (type.archived) continue;
    const always = touched.includes(type.id);
    const n = await store.setAvailabilityMany(type.propertyId, orgId, cells, source, !always);
    result.cells += n;
    if (always || n > 0) changed.add(type.propertyId);
  }
  for (const propertyId of changed) await queueAriPush(tx, orgId, propertyId, nowMs, source);
  result.overbooked = result.overbookings.length;
  return result;
}

/** From `today` to the end of the calendar: a room count, a unit or what shares rooms changed. */
export async function recomputeAhead(
  tx: Tx,
  orgId: string,
  roomTypeId: string,
  today: string,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  const family = await loadFamily(tx, roomTypeId);
  const last = await lastNightOf(
    tx,
    family.members.map((m) => m.id),
  );
  return recomputeAvailability(tx, orgId, roomTypeId, today, last ?? "", nowMs, source);
}

/**
 * Every night of a place counted again, writing only what turns out different: a calendar that
 * should have been right already is not pushed again.
 */
export async function recountAhead(
  tx: Tx,
  orgId: string,
  roomTypeId: string,
  today: string,
  nowMs: number,
): Promise<AvailabilityResult & { counted: string[] }> {
  await lockInventory(tx, [roomTypeId]);
  const family = await loadFamily(tx, roomTypeId);
  const counted = family.members.map((m) => m.id);
  const last = (await lastNightOf(tx, counted)) ?? "";
  const r =
    last < today
      ? { cells: 0, overbooked: 0, overbookings: [] }
      : await recount(tx, orgId, family, today, last, nowMs, "recount");
  await watchDoubleBookings(tx, orgId, nowMs, r.overbooked > 0);
  return { ...r, counted };
}

/**
 * The same for nights of several types, as a booking that changed leaves them. The rooms are taken
 * all at once, so two changes that touch the same types never wait for each other.
 */
export async function recomputeNights(
  tx: Tx,
  orgId: string,
  touched: ReadonlyArray<{ roomTypeId: string | null; date: string }>,
  nowMs: number,
  source: string,
): Promise<AvailabilityResult> {
  const result: AvailabilityResult = { cells: 0, overbooked: 0, overbookings: [] };
  const byType = new Map<string, string[]>();
  // nights without a room type have nothing to count until someone maps them
  for (const n of touched)
    if (n.roomTypeId !== null)
      byType.set(n.roomTypeId, [...(byType.get(n.roomTypeId) ?? []), n.date]);
  await lockInventory(tx, [...byType.keys()]);
  for (const [roomTypeId, dates] of byType) {
    const family = await loadFamily(tx, roomTypeId);
    for (const { from, to } of dateRuns(dates)) {
      const r = await recount(tx, orgId, family, from, to, nowMs, source, [roomTypeId]);
      result.cells += r.cells;
      result.overbookings.push(...r.overbookings);
    }
  }
  await watchDoubleBookings(tx, orgId, nowMs, result.overbookings.length > 0);
  // types that share rooms report the same night twice
  result.overbookings = [
    ...new Map(result.overbookings.map((o) => [`${o.roomTypeId}|${o.date}`, o])).values(),
  ];
  result.overbooked = result.overbookings.length;
  return result;
}

/**
 * How many of a room type are left on each night of a stay (half-open), counted now rather than read
 * from the calendar, which may be a few seconds behind. Before you sell on the answer, take the
 * rooms with `lockInventory`.
 */
export async function freeNights(
  tx: Tx,
  roomTypeId: string,
  arrivalDate: string,
  departureDate: string,
  nowIso: string,
  without: UseWithout = {},
): Promise<Map<string, number>> {
  if (departureDate <= arrivalDate) return new Map();
  const family = await loadFamily(tx, roomTypeId);
  const last = LocalDate.parse(departureDate).minusDays(1).toString();
  const byDate = await countNow(tx, family, nights(arrivalDate, last), nowIso, without);
  const archived = family.members.find((m) => m.id === roomTypeId)?.archived ?? true;
  return new Map(
    [...byDate].map(([date, free]) => [date, archived ? 0 : free.get(roomTypeId)!.available]),
  );
}

/** Dates as runs of consecutive nights, so a stay moved by months is not recomputed in between. */
export function dateRuns(dates: Iterable<string>): Array<{ from: string; to: string }> {
  const sorted = [...new Set(dates)].sort(byText);
  const out: Array<{ from: string; to: string }> = [];
  for (const date of sorted) {
    const run = out.at(-1);
    if (run && LocalDate.parse(run.to).plusDays(1).toString() === date) run.to = date;
    else out.push({ from: date, to: date });
  }
  return out;
}
