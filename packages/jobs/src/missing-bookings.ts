import {
  bookingNotTaken,
  bookingsTakenElsewhere,
  TAKEN_ELSEWHERE_DAYS,
  LocalDate,
  type AlertType,
  type Clock,
  type UnreadableRevision,
} from "@pms/core";
import { asSystem, DrizzleAnalyticsRepository, rawRows, sql, type Db, type Tx } from "@pms/db";

/** The listing a job is about. */
export interface Listing {
  orgId: string;
  propertyId: string;
}

const NOT_TAKEN: AlertType = "booking_not_taken";
const TAKEN_ELSEWHERE: AlertType = "bookings_taken_elsewhere";

/**
 * Tells the host about every reservation of a listing that reached us and could not be taken in,
 * and closes the alert of one that got in after all (spec 05 BK-10). It writes only when something
 * changed: the feed is read every minute.
 */
export async function watchNotTaken(
  db: Db,
  clock: Clock,
  at: Listing,
  failed: readonly UnreadableRevision[],
): Promise<{ raised: number; resolved: number }> {
  return asSystem(db, at.orgId, async (tx) => {
    const alerts = new DrizzleAnalyticsRepository(tx, at.orgId);
    const known = await alerts.standing([NOT_TAKEN], at.propertyId);
    if (failed.length === 0 && known.size === 0) return { raised: 0, resolved: 0 };
    const listing = await listingOf(tx, at.propertyId);
    const live = failed.map((booking) => bookingNotTaken({ ...listing, booking }));
    const fresh = live.filter((a) => !known.has(a.key));
    const raised =
      fresh.length > 0 ? await alerts.raise(fresh, clock.today(listing.timezone).toString()) : 0;
    const keys = new Set(live.map((a) => a.key));
    const over = [...known.keys()].some((k) => !keys.has(k));
    const resolved = over ? await alerts.resolveStale(NOT_TAKEN, [...keys], at.propertyId) : 0;
    return { raised, resolved };
  });
}

/**
 * Tells the host that another program takes this listing's reservations before we see them (BK-11).
 * It stays until they say it is dealt with, or until a week went by without it happening again.
 */
export async function watchTakenElsewhere(
  db: Db,
  clock: Clock,
  at: Listing,
  found: number,
): Promise<void> {
  await asSystem(db, at.orgId, async (tx) => {
    const alerts = new DrizzleAnalyticsRepository(tx, at.orgId);
    const known = (await alerts.standing([TAKEN_ELSEWHERE], at.propertyId)).get(at.propertyId);
    if (found === 0 && !known) return;
    const listing = await listingOf(tx, at.propertyId);
    const today = clock.today(listing.timezone);
    if (found > 0) {
      const bookings = Number(known?.facts.n ?? 0) + found;
      const last = today.toString();
      await alerts.raise([bookingsTakenElsewhere({ ...listing, bookings, last })], last);
      return;
    }
    const quietSince = LocalDate.parse(String(known!.facts.last));
    if (quietSince.plusDays(TAKEN_ELSEWHERE_DAYS).isBefore(today))
      await alerts.resolveStale(TAKEN_ELSEWHERE, [], at.propertyId);
  });
}

async function listingOf(
  tx: Tx,
  propertyId: string,
): Promise<{ propertyId: string; propertyTitle: string; timezone: string }> {
  const [p] = await rawRows<{ title: string; timezone: string }>(
    tx,
    sql`select title, timezone from property where id = ${propertyId}`,
  );
  return { propertyId, propertyTitle: p!.title, timezone: p!.timezone };
}

/**
 * Which listings to compare now (BK-11): every one of them in the nightly round, and every hour
 * those where a reservation is likely to be missing, because they came from another program not
 * long ago or because one was missing before.
 */
export async function listingsToCompare(db: Db, all: boolean): Promise<Listing[]> {
  const rows = await rawRows<{ org_id: string; id: string }>(
    db,
    // a sample portfolio has no channel to compare with (spec 12 §12.3b)
    sql`select p.org_id, p.id from property p join organization o on o.id = p.org_id
        where p.state in ('syncing','live') and p.archived_at is null
          and not coalesce((o.settings->>'sample')::boolean, false)
          and (${all}
            or p.moved_here_at > now() - ${TAKEN_ELSEWHERE_DAYS} * interval '1 day'
            or exists (select 1 from alert a where a.org_id = p.org_id and a.property_id = p.id
                         and a.type in (${NOT_TAKEN}, ${TAKEN_ELSEWHERE}) and a.state in ('open','acknowledged')))`,
  );
  return rows.map((r) => ({ orgId: r.org_id, propertyId: r.id }));
}
