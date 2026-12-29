import { closedRanges, DEFAULT_HORIZON_DAYS, icalFeed, LocalDate, type Crypto } from "@pms/core";
import {
  asSystem,
  DrizzleCalendarLinkRepository,
  rawRows,
  sql,
  withoutTenant,
  type Tx,
} from "@pms/db";
import { closedForSite } from "@pms/jobs";
import { placeName } from "@/lib/place";
import { container } from "./container";

/** How far ahead the calendar of a whole property goes. A linked site gets all there is. */
const PROPERTY_DAYS = 365;

/** The iCal link's secret part: a hash of the property's webhook token, so the token itself never leaves. */
export const icalToken = (crypto: Crypto, webhookToken: string): string =>
  crypto.sha256Hex(`ical:${webhookToken}`).slice(0, 40);

/** The same for the address one linked site gets (spec 06 §6.7a): it opens that calendar and no other. */
export const linkToken = (crypto: Crypto, linkId: string, webhookToken: string): string =>
  crypto.sha256Hex(`ical-link:${linkId}:${webhookToken}`).slice(0, 40);

/** `id`: a property, or a linked calendar. */
export const icalPath = (id: string, token: string): string => `/api/v1/ical/${id}/${token}.ics`;

/**
 * The calendar behind one of our addresses, or null when the address is none of ours. It is a
 * property's (every night that cannot be sold) or a linked site's: then the nights that site has
 * taken itself are left out, so it never gets its own guests back (spec 06 §6.7a, LINK-5).
 */
export async function calendarExport(
  id: string,
  token: string,
  /** The site came for it, as opposed to somebody opening the address in a browser. */
  bySite: boolean,
): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const c = await container();
  const [at] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{
      orgId: string;
      propertyId: string;
      title: string;
      timezone: string;
      webhookToken: string | null;
      roomTypeId: string | null;
      roomTypeTitle: string | null;
    }>(
      tx,
      sql`select org_id as "orgId", id as "propertyId", title, timezone, webhook_token as "webhookToken",
            null::uuid as "roomTypeId", null as "roomTypeTitle" from property where id = ${id} and archived_at is null
          union all
          select l.org_id, p.id, p.title, p.timezone, p.webhook_token, rt.id, rt.title from calendar_link l
            join property p on p.id = l.property_id join room_type rt on rt.id = l.room_type_id
            where l.id = ${id} and l.state <> 'removed' and p.archived_at is null`,
    ),
  );
  if (!at?.webhookToken) return null;
  const { orgId, propertyId, roomTypeId } = at;
  const right =
    roomTypeId === null
      ? icalToken(c.crypto, at.webhookToken)
      : linkToken(c.crypto, id, at.webhookToken);
  if (right !== token) return null;
  const nowMs = c.clock.now().epochMilliseconds;
  const now = new Date(nowMs).toISOString();
  const today = c.clock.today(at.timezone);
  const nights = await asSystem(c.db.db, orgId, async (tx) => {
    if (roomTypeId === null) return closedOnChannels(tx, propertyId, today.toString());
    if (bySite) await new DrizzleCalendarLinkRepository(tx, orgId, c.crypto).fetched(id, now);
    const to = today.plusDays(DEFAULT_HORIZON_DAYS - 1).toString();
    return closedForSite(tx, orgId, {
      propertyId,
      roomTypeId,
      linkId: id,
      from: today.toString(),
      to,
      nowMs,
    });
  });
  return icalFeed({
    calendarName: at.roomTypeTitle === null ? at.title : placeName(at.title, at.roomTypeTitle),
    propertyId,
    ranges: closedRanges([...nights]),
    stamp: now,
  });
}

/** Nights a channel may not sell: no room is left, or every rate plan is stopped. */
async function closedOnChannels(tx: Tx, propertyId: string, today: string): Promise<string[]> {
  const to = LocalDate.parse(today).plusDays(PROPERTY_DAYS).toString();
  const rows = await rawRows<{ date: string }>(
    tx,
    sql`select date::text from availability_day where property_id = ${propertyId} and date >= ${today}::date and date < ${to}::date
          group by date having bool_and(open_channels <= 0)
        union
        select date::text from rate_day where property_id = ${propertyId} and date >= ${today}::date and date < ${to}::date
          group by date having bool_and(coalesce((values->>'stopSell')::boolean, false))`,
  );
  return rows.map((r) => r.date);
}
