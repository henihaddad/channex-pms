import { localTime, type Clock, type LocalDate } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { rawRows, uuids, type Tx } from "./tenant.js";

/** The clock of an account that has no listings yet. */
const NOWHERE = "UTC";

/** The most common clock first; the oldest listing settles a tie. */
const MOST_FIRST = sql`count(*) desc, min(p.created_at), p.timezone`;

/** The clock most of an account's listings live by, inside another query. */
export const zoneOfMost = (orgId: string): SQL =>
  sql`coalesce((select p.timezone from property p where p.org_id = ${orgId} and p.archived_at is null
    group by p.timezone order by ${MOST_FIRST} limit 1), ${NOWHERE})`;

/**
 * The clocks an account's listings live by, the most common first; the oldest listing settles a
 * tie. With `propertyIds`, the clocks of those.
 */
export const listingZones = (
  tx: Tx,
  orgId: string,
  propertyIds?: readonly string[] | null,
): Promise<Array<{ zone: string; listings: number }>> =>
  rawRows(
    tx,
    sql`select p.timezone as zone, count(*)::int as listings from property p
        where p.org_id = ${orgId} and ${propertyIds?.length ? sql`p.id = any(${uuids(propertyIds)})` : sql`p.archived_at is null`}
        group by p.timezone order by ${MOST_FIRST}`,
  );

/**
 * The clock that most of an account's listings live by; an account without listings goes by UTC.
 * A night belongs to a place (spec 11 §11.5), so "today" on a page or in a job about all listings
 * is the day at this clock, never the server's.
 */
export async function portfolioZone(tx: Tx, orgId: string): Promise<string> {
  const [row] = await rawRows<{ zone: string }>(tx, sql`select ${zoneOfMost(orgId)} as zone`);
  return row!.zone;
}

/** The date a moment has where most of an account's listings are. */
export const portfolioDayOf = async (tx: Tx, orgId: string, moment: string): Promise<string> =>
  localTime(Date.parse(moment), await portfolioZone(tx, orgId)).date;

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

/** The clock of one listing. */
async function listingZone(tx: Tx, propertyId: string): Promise<string> {
  const [p] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${propertyId}`,
  );
  return p?.timezone ?? NOWHERE;
}

/** Today at one listing: what a page or a job about that listing goes by. */
export const listingToday = async (
  tx: Tx,
  propertyId: string,
  clock: Pick<Clock, "today">,
): Promise<LocalDate> => clock.today(await listingZone(tx, propertyId));

/** The date a moment has at one listing. */
export const listingDayOf = async (tx: Tx, propertyId: string, moment: string): Promise<string> =>
  localTime(Date.parse(moment), await listingZone(tx, propertyId)).date;
