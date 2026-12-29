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
    // of several revisions of one reservation the last one says how it stands
    const live = new Map(
      failed.map((booking) => {
        const alert = bookingNotTaken({ ...listing, booking });
        return [alert.key, alert];
      }),
    );
    const news = [...live.values()].filter(
      (a) => known.get(a.key)?.params?.what !== a.params?.what,
    );
    const raised =
      news.length > 0 ? await alerts.raise(news, clock.today(listing.timezone).toString()) : 0;
    const over = [...known.keys()].some((k) => !live.has(k));
    const resolved = over
      ? await alerts.resolveStale(NOT_TAKEN, [...live.keys()], at.propertyId)
      : 0;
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
      const bookings = Number(known?.params?.count ?? 0) + found;
      const last = today.toString();
      await alerts.raise([bookingsTakenElsewhere({ ...listing, bookings, last })], last);
      return;
    }
    const last = known?.params?.last;
    if (!last || LocalDate.parse(String(last)).plusDays(TAKEN_ELSEWHERE_DAYS).isBefore(today))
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
