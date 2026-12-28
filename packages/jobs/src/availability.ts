import {
  availableOn,
  byCharacter,
  connectedListings,
  DAY_BEGINS_AT,
  dayIn,
  DEFAULT_HORIZON_DAYS,
  LocalDate,
  type Part,
} from "@pms/core";
import { combinedParts, DrizzleAriStore, listingRooms, sql, takenByNight, type Tx } from "@pms/db";
import { queueAriPush } from "./ari-events.js";

/**
 * INV-2 in one place: available = count − booked − out of order − closed nights − holds, and
 * what is taken in the listing's parts or in a whole it belongs to (spec 06 §6.7b). Whoever
 * changes one of these calls this for the nights it touched; every listing whose availability
 * moves with it is written and queued for push, in the same transaction.
 */
export async function recomputeAvailability(
  tx: Tx,
  orgId: string,
  propertyId: string,
  roomTypeId: string,
  dateFrom: string,
  /** Last night, included. */
  dateTo: string,
  nowMs: number,
  source: string,
): Promise<{ cells: number; overbooked: number; overbookedHere: number }> {
  const none = { cells: 0, overbooked: 0, overbookedHere: 0 };
  const now = new Date(nowMs).toISOString();
  // nights past the calendar are worked out when the calendar gets there
  const end = LocalDate.parse(dayIn(now, DAY_BEGINS_AT)).plusDays(DEFAULT_HORIZON_DAYS).toString();
  const to = dateTo < end ? dateTo : end;
  if (dateFrom > to) return none;
  const c = await countsFor(tx, roomTypeId, { from: dateFrom, to, nowIso: now, alone: true });
  if (c?.listings.get(roomTypeId)?.propertyId !== propertyId) return none;

  const cells = nights(dateFrom, to).flatMap((date) =>
    c.moving.map((id) => ({
      propertyId: c.listings.get(id)!.propertyId,
      roomTypeId: id,
      date,
      ...c.on(id, date),
    })),
  );
  await new DrizzleAriStore(tx).setAvailabilities(orgId, cells, source);
  for (const id of new Set(cells.map((x) => x.propertyId)))
    await queueAriPush(tx, orgId, id, nowMs, source);
  return {
    cells: cells.length,
    overbooked: cells.filter((x) => x.overbookedBy > 0).length,
    /** Nights that this very listing has now given away more often than it has rooms. */
    overbookedHere: cells.filter((x) => x.overbookedBy > 0 && x.roomTypeId === roomTypeId).length,
  };
}

/**
 * Nights on which nothing is left of a listing. Leaving one calendar link out answers what a
 * site may be told: its own stays must not come back to it as nights we closed.
 */
export async function fullNights(tx: Tx, roomTypeId: string, q: Range): Promise<Set<string>> {
  const c = await countsFor(tx, roomTypeId, q);
  if (!c) return new Set();
  return new Set(nights(q.from, q.to).filter((date) => c.on(roomTypeId, date).available === 0));
}

/** Nights that would close, and nights that would open again, in one listing. */
export interface NightChanges {
  listingId: string;
  closes: string[];
  opens: string[];
}

/**
 * What the calendar would say if listings were combined differently (spec 06 §6.7b): for the
 * host to read before it is saved. `parts` is every combination there would be.
 */
export async function ifCombined(
  tx: Tx,
  q: Range & { around: readonly string[]; parts: readonly Part[] },
): Promise<NightChanges[]> {
  const before = await combinedParts(tx);
  const near = new Set(
    q.around.flatMap((id) => [...connectedListings(id, before), ...connectedListings(id, q.parts)]),
  );
  // what a listing has left also depends on the parts of the wholes it belongs to
  const all = new Set(
    [...near].flatMap((id) => [
      ...connectedListings(id, before),
      ...connectedListings(id, q.parts),
    ]),
  );
  const listings = await listingRooms(tx, [...all]);
  const rooms = new Map([...listings].map(([id, l]) => [id, l.rooms]));
  const taken = await takenByNight(tx, { listings, ...q });
  const range = nights(q.from, q.to);
  return [...near].flatMap((listingId) => {
    const full = (parts: readonly Part[], date: string) =>
      availableOn(listingId, rooms, parts, (x) => taken.get(`${x}|${date}`) ?? 0).available === 0;
    const closes = range.filter((d) => !full(before, d) && full(q.parts, d));
    const opens = range.filter((d) => full(before, d) && !full(q.parts, d));
    return closes.length + opens.length > 0 ? [{ listingId, closes, opens }] : [];
  });
}

interface Range {
  from: string;
  /** Last night, included. */
  to: string;
  nowIso: string;
  /** Whether rooms held for guests who are paying right now count (they do, unless told). */
  holds?: boolean;
  exceptLinkId?: string;
  exceptQuoteId?: string;
}

/** Everything the availability of a listing, and of those that move with it, is made of. */
async function countsFor(
  tx: Tx,
  roomTypeId: string,
  q: Range & {
    /** Whoever writes counts alone: two at once would each miss what the other just took. */
    alone?: boolean;
  },
) {
  const parts: Part[] = await combinedParts(tx);
  // always in the same order, so that two writers never wait for each other
  const moving = connectedListings(roomTypeId, parts).sort(byCharacter);
  const listings = await listingRooms(tx, [
    ...new Set(moving.flatMap((id) => connectedListings(id, parts))),
  ]);
  if (!listings.has(roomTypeId)) return null;
  if (q.alone)
    for (const id of [...new Set([...listings.values()].map((l) => l.propertyId))].sort(
      byCharacter,
    ))
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`availability:${id}`}, 0))`,
      );
  const rooms = new Map([...listings].map(([id, l]) => [id, l.rooms]));
  const taken = await takenByNight(tx, { listings, ...q });
  return {
    listings,
    moving,
    on: (id: string, date: string) =>
      availableOn(id, rooms, parts, (x) => taken.get(`${x}|${date}`) ?? 0),
  };
}

function nights(from: string, to: string): string[] {
  const out: string[] = [];
  const last = LocalDate.parse(to);
  for (let d = LocalDate.parse(from); !d.isAfter(last); d = d.plusDays(1)) out.push(d.toString());
  return out;
}
