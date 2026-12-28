import {
  doubleBookings,
  type AlertCandidate,
  type Clock,
  type Crypto,
  type DoubleBooking,
  type Part,
} from "@pms/core";
import {
  asSystem,
  combinedParts,
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  earliestToday,
  listingRooms,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { notifyTeam } from "./notifications.js";

export interface WatchDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}

export const DOUBLE_BOOKINGS_PATH = "/reservations/double-bookings";

/** A double booking on the clock of its listing: nights before `today` are over there. */
export interface DoubleThere extends DoubleBooking {
  today: string;
  timezone: string;
}

/**
 * Who wants the same bed from today on, worked out from what the calendar holds now. Today is each
 * listing's own: a night in New York is still ahead while Lisbon sleeps. With `combined`, as it
 * would be if listings were combined like that.
 */
export async function findDoubleBookings(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  clock: Pick<Clock, "today">,
  combined?: readonly Part[],
): Promise<DoubleThere[]> {
  const from = (await earliestToday(tx, orgId, clock)).toString();
  const claims = await new DrizzleCalendarLinkRepository(tx, orgId, crypto).claims(from);
  const parts = combined ?? (await combinedParts(tx));
  const listings = await listingRooms(tx, [
    ...new Set([...claims.map((c) => c.listingId), ...parts.map((p) => p.partId)]),
  ]);
  return doubleBookings({
    today: from,
    rooms: new Map([...listings].map(([id, l]) => [id, l.rooms])),
    parts,
    claims,
  })
    .map((d) => {
      const timezone = listings.get(d.listingId)?.timezone ?? "UTC";
      return { ...d, timezone, today: clock.today(timezone).toString() };
    })
    .filter((d) => d.to > d.today);
}

/**
 * DBL-1: looks for double bookings after anything that can make one, tells the team about each
 * of them once, and closes the alarm by itself when one of the stays has gone somewhere else.
 */
export async function watchDoubleBookings(
  deps: WatchDeps,
  orgId: string,
): Promise<{ open: number; told: number }> {
  return asSystem(deps.db, orgId, (tx) => watchDoubleBookingsIn(deps, tx, orgId));
}

/** The same in the caller's transaction. */
export async function watchDoubleBookingsIn(
  deps: Omit<WatchDeps, "db">,
  tx: Tx,
  orgId: string,
): Promise<{ open: number; told: number }> {
  const now = deps.clock.now().toString();
  const found = await findDoubleBookings(tx, orgId, deps.crypto, deps.clock);
  const alerts = new DrizzleAnalyticsRepository(tx, orgId);
  await alerts.resolveStale(
    "double_booking",
    found.map((d) => d.key),
  );
  if (found.length === 0) return { open: 0, told: 0 };
  const names = await listingNames(tx, [...new Set(found.map((d) => d.listingId))]);
  const named = found.flatMap((d) => {
    const listing = names.get(d.listingId);
    return listing ? [{ d, listing }] : [];
  });
  const fresh = new Set(
    await alerts.raiseNew(
      named.map(({ d, listing }): AlertCandidate => ({
        type: "double_booking",
        propertyId: listing.propertyId,
        key: d.key,
        severity: "critical",
        title: `Double booking at ${listing.title}`,
        detail: `${String(d.claims.length)} stays want the nights from ${d.from} to ${d.to}.`,
        link: DOUBLE_BOOKINGS_PATH,
        facts: { home: listing.title, count: d.claims.length, from: d.from, to: d.to },
      })),
      (await portfolioToday(tx, orgId, deps.clock)).toString(),
    ),
  );
  for (const { d, listing } of named)
    if (fresh.has(d.key))
      await notifyTeam(tx, orgId, now, {
        kind: "double_booking",
        to: null,
        propertyId: listing.propertyId,
        params: { property: listing.title, from: d.from, to: d.to },
        path: DOUBLE_BOOKINGS_PATH,
        text: `Two stays want ${listing.title} from ${d.from} to ${d.to}`,
        dedupeKey: d.key,
      });
  if (fresh.size > 0)
    deps.log.error({ orgId, told: fresh.size, open: found.length }, "double_booking.found");
  return { open: found.length, told: fresh.size };
}

/** Everybody with a calendar, now and then: whatever missed its event is found all the same. */
export async function watchAllDoubleBookings(deps: WatchDeps): Promise<{ told: number }> {
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from property where archived_at is null`,
    ),
  );
  let told = 0;
  for (const { id } of orgs) told += (await watchDoubleBookings(deps, id)).told;
  return { told };
}

/** What people call a listing: the house, and the room in it when there are several kinds. */
export async function listingNames(
  tx: Tx,
  ids: readonly string[],
): Promise<Map<string, { title: string; propertyId: string; propertyTitle: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await rawRows<{
    id: string;
    property_id: string;
    property: string;
    room: string;
    kinds: number;
  }>(
    tx,
    sql`select rt.id, rt.property_id, p.title as property, rt.title as room,
        (select count(*)::int from room_type x where x.property_id = p.id and x.archived_at is null) as kinds
      from room_type rt join property p on p.id = rt.property_id
      where rt.id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
  );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        title: r.kinds > 1 ? `${r.property}, ${r.room}` : r.property,
        propertyId: r.property_id,
        propertyTitle: r.property,
      },
    ]),
  );
}
