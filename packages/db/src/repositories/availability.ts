import type { Part } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";

const inList = (ids: readonly string[]): SQL =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The combined listings of the organization (spec 06 §6.7b): few rows, read whole. */
export async function combinedParts(tx: Tx): Promise<Part[]> {
  return rawRows<{ wholeId: string; partId: string; needs: number }>(
    tx,
    sql`select p.whole_id as "wholeId", p.part_id as "partId", p.needs from room_type_part p
      join room_type w on w.id = p.whole_id and w.archived_at is null
      join room_type r on r.id = p.part_id and r.archived_at is null
      order by p.whole_id, p.part_id`,
  );
}

/**
 * Pairs of listings where one stay in `source` is enough to fill `target`: the whole house and
 * its floors, both ways, and two wholes that share a floor. One row per pair.
 */
export const TIED_LISTINGS = sql`(
  select p.part_id as target, p.whole_id as source from room_type_part p join room_type r on r.id = p.part_id
    where p.needs >= r.count_of_rooms
  union
  select p.whole_id, p.part_id from room_type_part p join room_type r on r.id = p.part_id
    where r.count_of_rooms - 1 < p.needs
  union
  select b.whole_id, a.whole_id from room_type_part a
    join room_type_part b on b.part_id = a.part_id and b.whole_id <> a.whole_id
    join room_type r on r.id = a.part_id where r.count_of_rooms - a.needs < b.needs)`;

/** Whether a listing is full on a night because one it is combined with has somebody, or is closed. */
export const takenWithAnother = (listing: SQL, day: SQL): SQL => sql`exists (
  select 1 from ${TIED_LISTINGS} d join room_type s on s.id = d.source
  where d.target = ${listing} and (
    exists (select 1 from booking_room_day x where x.property_id = s.property_id and x.date = ${day}
      and x.room_type_id = s.id and x.status = 'confirmed')
    or exists (select 1 from unit_block k where k.property_id = s.property_id and k.room_type_id = s.id
      and k.cancelled_at is null and k.reduces_availability and k.date_from <= ${day} and k.date_to > ${day})))`;

/** The other properties whose rooms are sold together with some of this one's. */
export async function tiedProperties(tx: Tx, propertyId: string): Promise<string[]> {
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`select distinct t.property_id as id from ${TIED_LISTINGS} d join room_type s on s.id = d.source
      join room_type t on t.id = d.target where s.property_id = ${propertyId} and t.property_id <> s.property_id`,
  );
  return rows.map((r) => r.id);
}

export interface ListingRooms {
  propertyId: string;
  rooms: number;
  timezone: string;
}

/** How many rooms listings have, and whose they are. */
export async function listingRooms(
  tx: Tx,
  ids: readonly string[],
): Promise<Map<string, ListingRooms>> {
  if (ids.length === 0) return new Map();
  const rows = await rawRows<ListingRooms & { id: string }>(
    tx,
    sql`select rt.id, rt.property_id as "propertyId", rt.count_of_rooms as rooms, p.timezone
        from room_type rt join property p on p.id = rt.property_id where rt.id in (${inList(ids)})`,
  );
  return new Map(rows.map(({ id, ...r }) => [id, r]));
}

/**
 * What listings have taken themselves on each night (INV-2): confirmed stays, closed nights,
 * units out of order and the holds of guests who are paying right now. The key is
 * `<room type>|<date>`; a night that is not there has nothing taken.
 */
export async function takenByNight(
  tx: Tx,
  q: {
    listings: ReadonlyMap<string, ListingRooms>;
    from: string;
    /** Last night, included. */
    to: string;
    nowIso: string;
    /** Rooms held for guests who are paying right now count, unless this is false. */
    holds?: boolean;
    /** Leaves out the nights one calendar link closes: what is taken without that site. */
    exceptLinkId?: string;
    /** Leaves out the nights that are kept free for one offer: what its own guest can have. */
    exceptQuoteId?: string;
  },
): Promise<Map<string, number>> {
  const ids = [...q.listings.keys()];
  if (ids.length === 0) return new Map();
  const types = inList(ids);
  const properties = inList([...new Set([...q.listings.values()].map((l) => l.propertyId))]);
  const rows = await rawRows<{ room_type_id: string; date: string; n: number }>(
    tx,
    sql`select room_type_id, date::text as date, sum(n)::int as n from (
      select room_type_id, date, count(*) as n from booking_room_day
        where property_id in (${properties}) and room_type_id in (${types}) and status = 'confirmed'
          and date between ${q.from}::date and ${q.to}::date
        group by 1, 2
      union all
      select b.room_type_id, d::date, count(*) from unit_block b,
          generate_series(greatest(b.date_from, ${q.from}::date), least(b.date_to - 1, ${q.to}::date), '1 day') d
        where b.property_id in (${properties}) and b.room_type_id in (${types})
          and b.reduces_availability and b.cancelled_at is null
          and b.date_from <= ${q.to}::date and b.date_to > ${q.from}::date
          ${q.exceptLinkId ? sql`and b.calendar_link_id is distinct from ${q.exceptLinkId}::uuid` : sql``}
        group by 1, 2
      union all
      select h.room_type_id, d::date, sum(h.rooms) from booking_hold h,
          generate_series(greatest(h.arrival_date, ${q.from}::date), least(h.departure_date - 1, ${q.to}::date), '1 day') d
        where h.property_id in (${properties}) and h.room_type_id in (${types})
          and h.state = 'held' and h.expires_at > ${q.nowIso} and ${q.holds !== false}
          ${q.exceptQuoteId ? sql`and h.stay_quote_id is distinct from ${q.exceptQuoteId}::uuid` : sql``}
          and h.arrival_date <= ${q.to}::date and h.departure_date > ${q.from}::date
        group by 1, 2
      union all
      select u.room_type_id, d::date, count(*) from unit u,
          generate_series(${q.from}::date, ${q.to}::date, '1 day') d
        where u.room_type_id in (${types}) and u.status = 'out_of_order' and u.archived_at is null
        group by 1, 2
    ) x group by 1, 2`,
  );
  return new Map(rows.map((r) => [`${r.room_type_id}|${r.date}`, r.n]));
}

/** Replaces what a listing is made of; no parts makes it a listing of its own again. */
export async function saveCombinedParts(
  tx: Tx,
  orgId: string,
  wholeId: string,
  parts: ReadonlyArray<{ partId: string; needs: number }>,
  userId?: string,
): Promise<void> {
  const keep = parts.map((p) => p.partId);
  await tx.execute(
    sql`delete from room_type_part where whole_id = ${wholeId} ${keep.length > 0 ? sql`and part_id not in (${inList(keep)})` : sql``}`,
  );
  for (const p of parts)
    await tx.execute(
      sql`insert into room_type_part (whole_id, part_id, org_id, needs, created_by)
        values (${wholeId}, ${p.partId}, ${orgId}, ${p.needs}, ${userId ?? null})
        on conflict (whole_id, part_id) do update set needs = excluded.needs`,
    );
}
