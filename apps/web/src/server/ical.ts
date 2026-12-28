import { closedRanges, DEFAULT_HORIZON_DAYS, icalFeed, LocalDate, type Crypto } from "@pms/core";
import {
  asSystem,
  DrizzleCalendarLinkRepository,
  rawRows,
  sql,
  withoutTenant,
  type Tx,
} from "@pms/db";
import { fullNights, listingNames } from "@pms/jobs";
import { container } from "./container";

/** How far ahead the calendar of a whole property goes. A linked site gets all there is. */
const PROPERTY_DAYS = 365;

/** The iCal link's secret part: a hash of the property's webhook token, so the token itself never leaves. */
export const icalToken = (crypto: Crypto, webhookToken: string): string =>
  crypto.sha256Hex(`ical:${webhookToken}`).slice(0, 40);

/** The same for the address one linked site gets (spec 06 §6.7a): it opens that calendar and no other. */
export const linkToken = (crypto: Crypto, linkId: string, webhookToken: string): string =>
  crypto.sha256Hex(`ical-link:${linkId}:${webhookToken}`).slice(0, 40);

export const icalPath = (id: string, token: string): string => `/api/v1/ical/${id}/${token}.ics`;

/**
 * The calendar behind one of our addresses, or null when the address is not one of ours. An
 * address is a property's (every night that cannot be sold) or a linked site's: then the
 * nights that site has taken itself are left out, so it never gets its own guests back.
 */
export async function calendarExport(
  id: string,
  token: string,
  /** The site fetched it, as opposed to somebody opening the address in a browser. */
  bySite: boolean,
): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const c = await container();
  const [p] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{
      org_id: string;
      property_id: string;
      title: string;
      webhook_token: string | null;
      room_type_id: string | null;
      timezone: string;
    }>(
      tx,
      sql`select org_id, id as property_id, title, webhook_token, null::uuid as room_type_id, timezone from property
            where id = ${id} and archived_at is null
          union all
          select l.org_id, p.id, p.title, p.webhook_token, l.room_type_id, p.timezone from calendar_link l
            join property p on p.id = l.property_id
            where l.id = ${id} and l.state <> 'removed' and p.archived_at is null`,
    ),
  );
  if (!p?.webhook_token) return null;
  const listing = p.room_type_id;
  const right =
    listing === null
      ? icalToken(c.crypto, p.webhook_token)
      : linkToken(c.crypto, id, p.webhook_token);
  if (right !== token) return null;
  const now = c.clock.now().toString();
  const today = c.clock.today(p.timezone).toString();
  return asSystem(c.db.db, p.org_id, async (tx) => {
    if (listing === null)
      return feed(p.title, p.property_id, await propertyNights(tx, p.property_id, today), now);
    if (bySite)
      await new DrizzleCalendarLinkRepository(tx, p.org_id, c.crypto).update(
        id,
        { fetchedAt: now },
        now,
      );
    const names = await listingNames(tx, [listing]);
    const nights = await listingNights(tx, listing, id, today, now);
    return feed(names.get(listing)?.title ?? p.title, p.property_id, nights, now);
  });
}

const feed = (calendarName: string, propertyId: string, nights: string[], stamp: string) =>
  icalFeed({ calendarName, propertyId, ranges: closedRanges(nights), stamp });

/** Nights on which a property has nothing to sell: no room left, or every plan stopped. */
async function propertyNights(tx: Tx, propertyId: string, today: string): Promise<string[]> {
  const rows = await rawRows<{ date: string }>(
    tx,
    sql`select date::text from availability_day where property_id = ${propertyId}
          and date >= ${today}::date and date < ${today}::date + ${PROPERTY_DAYS}::int
          group by date having bool_and(available <= 0)
        union
        select date::text from rate_day where property_id = ${propertyId}
          and date >= ${today}::date and date < ${today}::date + ${PROPERTY_DAYS}::int
          group by date having bool_and(coalesce((values->>'stopSell')::boolean, false))`,
  );
  return rows.map((r) => r.date);
}

/** The same for one listing, without what one linked site has taken itself. */
async function listingNights(
  tx: Tx,
  roomTypeId: string,
  linkId: string,
  today: string,
  nowIso: string,
): Promise<string[]> {
  const to = LocalDate.parse(today)
    .plusDays(DEFAULT_HORIZON_DAYS - 1)
    .toString();
  const full = await fullNights(tx, roomTypeId, { from: today, to, nowIso, exceptLinkId: linkId });
  const stopped = await rawRows<{ date: string }>(
    tx,
    sql`select d.date::text from rate_day d join rate_plan rp on rp.id = d.rate_plan_id
          where rp.room_type_id = ${roomTypeId} and rp.archived_at is null and d.date between ${today}::date and ${to}::date
          group by d.date having bool_and(coalesce((d.values->>'stopSell')::boolean, false))`,
  );
  return [...full, ...stopped.map((r) => r.date)];
}
