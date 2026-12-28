import type { Clock, LocalDate } from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "./tenant.js";

/** The clock of an account that has no listings yet. */
const NOWHERE = "UTC";

/**
 * The clocks an account's listings live by, the most common first; the oldest listing settles a
 * tie. With `propertyId`, the clock of that one.
 */
export const listingZones = (
  tx: Tx,
  orgId: string,
  propertyId?: string | null,
): Promise<Array<{ zone: string; listings: number }>> =>
  rawRows(
    tx,
    sql`select timezone as zone, count(*)::int as listings from property
        where org_id = ${orgId} and ${propertyId ? sql`id = ${propertyId}` : sql`archived_at is null`}
        group by timezone order by count(*) desc, min(created_at), timezone`,
  );

/**
 * The clock that most of an account's listings live by; an account without listings goes by UTC.
 * A night belongs to a place (spec 11 §11.5), so "today" on a page or in a job about all listings
 * is the day at this clock, never the server's.
 */
export async function portfolioZone(tx: Tx, orgId: string): Promise<string> {
  return (await listingZones(tx, orgId))[0]?.zone ?? NOWHERE;
}

/** Today where most of an account's listings are. */
export async function portfolioToday(
  tx: Tx,
  orgId: string,
  clock: Pick<Clock, "today">,
): Promise<LocalDate> {
  return clock.today(await portfolioZone(tx, orgId));
}

/**
 * The first day that is not over yet at every listing: where a job about each listing's own nights
 * begins, so that tonight still counts where it is evening.
 */
export async function earliestToday(
  tx: Tx,
  orgId: string,
  clock: Pick<Clock, "today">,
): Promise<LocalDate> {
  const days = (await listingZones(tx, orgId)).map((z) => clock.today(z.zone));
  return days.reduce((a, b) => (b.isBefore(a) ? b : a), days[0] ?? clock.today(NOWHERE));
}

/** Today at one listing: what a page or a job about that listing goes by. */
export async function listingToday(
  tx: Tx,
  propertyId: string,
  clock: Pick<Clock, "today">,
): Promise<LocalDate> {
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return clock.today(p?.timezone ?? NOWHERE);
}
