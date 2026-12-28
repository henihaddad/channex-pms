import { sql, type SQL } from "drizzle-orm";
import { doubleBookings, type RoomTypePart, type SharedType, byText } from "@pms/core";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { BOOKED_AT_ISO } from "./booked-at.js";

export interface FamilyMember {
  id: string;
  title: string;
  propertyId: string;
  propertyTitle: string;
  /** How many of it exist. */
  count: number;
  /** Taken out of use: it gets no new nights, but the guests it still has are in the house. */
  archived: boolean;
}

/** A room type and everything it shares rooms with, wherever it is listed (spec 06 §6.2a). */
export interface InventoryFamily {
  members: FamilyMember[];
  parts: RoomTypePart[];
}

/** Every type that is linked to one of `ids`, directly or not, and those types themselves. */
const familyIds = (ids: readonly string[]) => sql`
  recursive family(id) as (
    select unnest(${uuids(ids)})
    union
    select case when p.whole_id = f.id then p.part_id else p.whole_id end
    from family f join room_type_part p on p.whole_id = f.id or p.part_id = f.id)`;

export const loadFamily = (tx: Tx, roomTypeId: string): Promise<InventoryFamily> =>
  loadFamilies(tx, [roomTypeId]);

/** Several families at once, as one: types that have nothing to do with each other do no harm. */
export async function loadFamilies(
  tx: Tx,
  roomTypeIds: readonly string[],
): Promise<InventoryFamily> {
  const members = await rawRows<FamilyMember & { parts: RoomTypePart[] | null }>(
    tx,
    sql`with ${familyIds(roomTypeIds)}
      select rt.id, rt.title, rt.property_id as "propertyId", p.title as "propertyTitle", rt.count_of_rooms as count,
        (rt.archived_at is not null or p.archived_at is not null) as archived,
        (select jsonb_agg(jsonb_build_object('wholeId', x.whole_id, 'partId', x.part_id, 'units', x.units) order by x.created_at, x.part_id)
          from room_type_part x where x.whole_id = rt.id) as parts
      from family f join room_type rt on rt.id = f.id join property p on p.id = rt.property_id
      order by rt.id`,
  );
  return {
    members: members.map(({ parts: _, ...m }) => m),
    parts: members.flatMap((m) => m.parts ?? []),
  };
}

/**
 * What a property's room types share with others, in the property or outside it; null when nothing
 * does, which is most of the time.
 */
export async function loadSharing(tx: Tx, propertyId: string): Promise<InventoryFamily | null> {
  const linked = await rawRows<{ id: string }>(
    tx,
    sql`select rt.id from room_type rt where rt.property_id = ${propertyId}
        and exists (select 1 from room_type_part x where x.whole_id = rt.id or x.part_id = rt.id)`,
  );
  return linked.length === 0
    ? null
    : loadFamilies(
        tx,
        linked.map((r) => r.id),
      );
}

/** Every place that is sold in more than one way, and what with. */
export async function loadAllSharing(tx: Tx): Promise<InventoryFamily> {
  const linked = await rawRows<{ id: string }>(
    tx,
    sql`select whole_id as id from room_type_part union select part_id from room_type_part`,
  );
  return linked.length === 0
    ? { members: [], parts: [] }
    : loadFamilies(
        tx,
        linked.map((r) => r.id),
      );
}

/** Says what `wholeId` is made of, in place of whatever it was. The caller has checked it can be. */
export async function writeParts(
  tx: Tx,
  orgId: string,
  wholeId: string,
  parts: ReadonlyArray<{ partId: string; units: number }>,
  by: string | null,
): Promise<void> {
  const ids = parts.map((p) => p.partId);
  await tx.execute(
    sql`delete from room_type_part where whole_id = ${wholeId} ${ids.length > 0 ? sql`and part_id <> all(${uuids(ids)})` : sql``}`,
  );
  for (const p of parts)
    await tx.execute(
      sql`insert into room_type_part (org_id, whole_id, part_id, units, created_by) values (${orgId}, ${wholeId}, ${p.partId}, ${p.units}, ${by})
          on conflict (whole_id, part_id) do update set units = excluded.units`,
    );
}

/** What the calendar says is left to sell, per type and night, from `from` on. */
export async function openNights(
  tx: Tx,
  roomTypeIds: readonly string[],
  from: string,
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (roomTypeIds.length === 0) return out;
  const rows = await rawRows<{ id: string; date: string; n: number }>(
    tx,
    sql`select room_type_id as id, date::text, available as n from availability_day
        where room_type_id = any(${uuids(roomTypeIds)}) and date >= ${from} order by date`,
  );
  for (const r of rows) (out.get(r.id) ?? out.set(r.id, new Map()).get(r.id)!).set(r.date, r.n);
  return out;
}

/** A place that can be sold as a whole or be part of one, for somebody who picks from a list. */
export interface Combinable {
  id: string;
  title: string;
  propertyId: string;
  propertyTitle: string;
  propertyKind: string;
  city: string | null;
  count: number;
  sleeps: number;
  /** The same for listings at one address; null when no street is known. */
  address: string | null;
}

export async function combinables(tx: Tx): Promise<Combinable[]> {
  return rawRows<Combinable>(
    tx,
    // "Rua do Duque 21," and "rua do duque  21" are one house
    sql`select rt.id, rt.title, p.id as "propertyId", p.title as "propertyTitle", p.kind as "propertyKind", nullif(p.address->>'city', '') as city,
          rt.count_of_rooms as count, rt.max_occupancy as sleeps,
          case when coalesce(p.address->>'street', '') <> '' then
            trim(regexp_replace(lower(concat_ws(' ', p.address->>'street', p.address->>'postcode', p.address->>'city')), '[[:space:][:punct:]]+', ' ', 'g')) end as address
        from room_type rt join property p on p.id = rt.property_id
        where rt.archived_at is null and p.archived_at is null order by p.title, rt.title, rt.id`,
  );
}

/** How many nights the other listings keep each type closed, up to and including `to`. */
export async function nightsTaken(
  tx: Tx,
  roomTypeIds: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, number>> {
  if (roomTypeIds.length === 0) return new Map();
  const rows = await rawRows<{ id: string; n: number }>(
    tx,
    sql`select room_type_id as id, count(*)::int as n from availability_day
        where room_type_id = any(${uuids(roomTypeIds)}) and date between ${from} and ${to} and taken > 0 group by 1`,
  );
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** The property itself and every other one with a listing of the same rooms. */
export async function linkedProperties(tx: Tx, propertyId: string): Promise<string[]> {
  const shared = await loadSharing(tx, propertyId);
  return [...new Set([propertyId, ...(shared?.members ?? []).map((m) => m.propertyId)])];
}

/**
 * One at a time for a place: whoever changes what is sold, held or blocked there waits here for the
 * other to finish, and only then reads (spec 05 §5.4.2). Without it two bookings in the same second
 * each count without the other. Types are taken in one order, so two callers never wait for each
 * other; somebody who touches several types asks for all of them at once.
 */
export async function lockInventory(tx: Tx, roomTypeIds: readonly string[]): Promise<void> {
  const held = new Set<string>();
  for (;;) {
    // linking and unlinking takes these locks too: once we have them, look again who is family
    const missing = (await familyRoots(tx, roomTypeIds)).filter((r) => !held.has(r));
    if (missing.length === 0) return;
    for (const root of missing) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${root}, 0))`);
      held.add(root);
    }
  }
}

/** One name per family, the same whichever member is asked about, in one order. */
async function familyRoots(tx: Tx, roomTypeIds: readonly string[]): Promise<string[]> {
  if (roomTypeIds.length === 0) return [];
  const rows = await rawRows<{ root: string }>(
    tx,
    sql`select distinct (
        with ${sql`recursive family(id) as (
          select a.id
          union
          select case when p.whole_id = f.id then p.part_id else p.whole_id end
          from family f join room_type_part p on p.whole_id = f.id or p.part_id = f.id)`}
        select min(id::text) from family) as root
      from unnest(${uuids(roomTypeIds)}) a(id) order by root`,
  );
  return rows.map((r) => r.root);
}

/** What to leave out of the count: a stay that wants to move does not stand in its own way. */
export interface UseWithout {
  bookingId?: string;
  bookingRoomId?: string;
  blockId?: string | null;
}

/**
 * How many of each type are booked, held for a guest at the checkout, or out of use, per night, as
 * `type|date`. Everything that takes a room off sale is counted here and nowhere else (INV-2).
 */
export async function inventoryUse(
  tx: Tx,
  family: Pick<InventoryFamily, "members">,
  dateFrom: string,
  dateTo: string,
  nowIso: string,
  without: UseWithout = {},
): Promise<Map<string, number>> {
  const types = uuids(family.members.map((m) => m.id));
  const properties = uuids([...new Set(family.members.map((m) => m.propertyId))]);
  const others = [
    without.bookingId
      ? sql`and not exists (select 1 from booking_room br where br.id = d.booking_room_id and br.booking_id = ${without.bookingId})`
      : sql``,
    without.bookingRoomId ? sql`and d.booking_room_id <> ${without.bookingRoomId}` : sql``,
  ];
  const rows = await rawRows<{ id: string; date: string; n: number }>(
    tx,
    sql`select room_type_id as id, date::text, sum(n)::int as n from (
        select d.room_type_id, d.date, count(*) as n from booking_room_day d
          where d.property_id = any(${properties}) and d.date between ${dateFrom} and ${dateTo}
            and d.room_type_id = any(${types}) and d.status = 'confirmed' ${sql.join(others, sql` `)}
          group by 1, 2
        union all
        -- a unit blocked for two reasons is still one unit
        select x.room_type_id, x.date, count(*) from (
            select b.room_type_id, g::date as date, coalesce(b.unit_id, b.id) as taken from unit_block b,
                generate_series(greatest(b.date_from, ${dateFrom}::date), least(b.date_to - 1, ${dateTo}::date), interval '1 day') g
              where b.property_id = any(${properties}) and b.room_type_id = any(${types}) and b.reduces_availability
                and b.cancelled_at is null and b.date_from <= ${dateTo} and b.date_to > ${dateFrom}
                ${without.blockId ? sql`and b.id <> ${without.blockId}` : sql``}
            union
            select u.room_type_id, g::date, u.id from unit u, generate_series(${dateFrom}::date, ${dateTo}::date, interval '1 day') g
              where u.room_type_id = any(${types}) and u.status = 'out_of_order' and u.archived_at is null
          ) x group by 1, 2
        union all
        -- BE-5: a live hold is a room we cannot sell twice while a guest types a card number
        select h.room_type_id, g::date, sum(h.rooms) from booking_hold h,
            generate_series(greatest(h.arrival_date, ${dateFrom}::date), least(h.departure_date - 1, ${dateTo}::date), interval '1 day') g
          where h.room_type_id = any(${types}) and h.state = 'held' and h.expires_at > ${nowIso}
            and h.arrival_date <= ${dateTo} and h.departure_date > ${dateFrom}
          group by 1, 2
      ) used group by 1, 2`,
  );
  return new Map(rows.map((r) => [`${r.id}|${r.date}`, r.n]));
}

/** The members as `sharedAvailability` wants them, on one night. */
export const typesOn = (
  family: Pick<InventoryFamily, "members">,
  use: ReadonlyMap<string, number>,
  date: string,
): SharedType[] =>
  family.members.map((m) => ({ id: m.id, count: m.count, used: use.get(`${m.id}|${date}`) ?? 0 }));

/** The last night the calendar knows for these types: a new link recomputes up to there. */
export async function lastNightOf(tx: Tx, roomTypeIds: readonly string[]): Promise<string | null> {
  if (roomTypeIds.length === 0) return null;
  const [r] = await rawRows<{ last: string | null }>(
    tx,
    sql`select max(date)::text as last from availability_day where room_type_id = any(${uuids(roomTypeIds)})`,
  );
  return r?.last ?? null;
}

/** Everything with nights still to come on the calendar. */
export async function typesAhead(tx: Tx, today: string): Promise<string[]> {
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`select rt.id from room_type rt where rt.archived_at is null
        and exists (select 1 from availability_day a where a.room_type_id = rt.id and a.date >= ${today}) order by rt.id`,
  );
  return rows.map((r) => r.id);
}

// ---- double bookings (spec 06 §6.2b) --------------------------------------------------------------

/** One room of a booking that wants a place somebody else has, or that is closed. */
export interface ClashingStay {
  bookingId: string;
  bookingRoomId: string;
  propertyId: string;
  propertyTitle: string;
  roomTypeId: string;
  roomTypeTitle: string;
  arrivalDate: string;
  departureDate: string;
  otaName: string;
  /** When the guest booked, as the channel tells it. */
  bookedAt: string;
}

export interface DoubleBookingRow {
  /** The same as long as the same stays are involved, whichever nights are still to come. */
  key: string;
  kind: "stays" | "closed";
  nights: string[];
  by: number;
  /** Who booked first comes first. */
  stays: ClashingStay[];
  /** Rooms (`bookingRoomId`) that solve it when moved elsewhere on their own. */
  solvedBy: string[];
}

/** Every double booking from `from` on. Costs one look at an empty index when there is none. */
export async function loadDoubleBookings(tx: Tx, from: string): Promise<DoubleBookingRow[]> {
  const short = await rawRows<{ id: string }>(
    tx,
    sql`select distinct room_type_id as id from availability_day where overbooked > 0 and date >= ${from} order by 1`,
  );
  const seen = new Set<string>();
  const out: DoubleBookingRow[] = [];
  for (const { id } of short) {
    if (seen.has(id)) continue;
    const family = await loadFamily(tx, id);
    for (const m of family.members) seen.add(m.id);
    out.push(...(await clashesIn(tx, family, from)));
  }
  return out.sort((a, b) => a.nights[0]!.localeCompare(b.nights[0]!));
}

async function clashesIn(
  tx: Tx,
  family: InventoryFamily,
  from: string,
): Promise<DoubleBookingRow[]> {
  const types = uuids(family.members.map((m) => m.id));
  const stays = await rawRows<ClashingStay & { nights: string[] }>(
    tx,
    sql`select br.booking_id as "bookingId", br.id as "bookingRoomId", rt.property_id as "propertyId", p.title as "propertyTitle",
        rt.id as "roomTypeId", rt.title as "roomTypeTitle", br.checkin_date::text as "arrivalDate", br.checkout_date::text as "departureDate",
        coalesce(b.ota_name, '') as "otaName", ${BOOKED_AT_ISO} as "bookedAt",
        d.nights
      from (select booking_room_id, array_agg(date::text order by date) as nights from booking_room_day
              where property_id = any(${uuids([...new Set(family.members.map((m) => m.propertyId))])}) and date >= ${from}
                and room_type_id = any(${types}) and status = 'confirmed' group by 1) d
        join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id
        join room_type rt on rt.id = br.room_type_id join property p on p.id = rt.property_id
      order by 10, br.id`,
  );
  const closed = await rawRows<{ roomTypeId: string; date: string; units: number }>(
    tx,
    sql`with last as (select max(date) as d from availability_day where room_type_id = any(${types}) and overbooked > 0)
      select x.id as "roomTypeId", x.date::text, count(*)::int as units from (
        select b.room_type_id as id, g::date as date, coalesce(b.unit_id, b.id) as unit from unit_block b, last,
            generate_series(greatest(b.date_from, ${from}::date), least(b.date_to - 1, last.d), interval '1 day') g
          where b.room_type_id = any(${types}) and b.reduces_availability and b.cancelled_at is null and b.date_to > ${from}
        union
        select u.room_type_id, g::date, u.id from unit u, last, generate_series(${from}::date, last.d, interval '1 day') g
          where u.room_type_id = any(${types}) and u.status = 'out_of_order' and u.archived_at is null) x group by 1, 2`,
  );
  const byRoom = new Map(stays.map((s) => [s.bookingRoomId, s]));
  return doubleBookings({
    types: family.members,
    parts: family.parts,
    stays: stays.map((s) => ({ id: s.bookingRoomId, roomTypeId: s.roomTypeId, nights: s.nights })),
    closed,
  }).map((f) => ({
    key: keyOf(f.stayIds.map((id) => byRoom.get(id)!.bookingId)),
    kind: f.kind,
    nights: f.nights,
    by: f.by,
    stays: f.stayIds.map((id) => {
      const { nights: _, ...stay } = byRoom.get(id)!;
      return stay;
    }),
    solvedBy: f.solvedBy,
  }));
}

/** The bookings by the random end of their ids: short enough for an index with twenty of them. */
function keyOf(bookingIds: readonly string[]): string {
  const ids = [...new Set(bookingIds)].sort(byText);
  const more = ids.length > 20 ? `+${String(ids.length - 20)}` : "";
  return (
    ids
      .slice(0, 20)
      .map((id) => id.slice(-12))
      .join("-") + more
  );
}

// ---- how rooms are counted in numbers (spec 11 §11.1) ---------------------------------------------

/**
 * `whole(id, rooms)`: the types made only of rooms of their own property, with how many rooms one
 * of them is. They are another way to sell rooms that are counted already, so a report counts the
 * rooms. A whole with a part listed elsewhere is a listing of its own and counts as itself.
 */
export const WHOLES = sql`whole(id, rooms) as (
  with recursive takes(whole_id, part_id, units, inside) as (
    select x.whole_id, x.part_id, x.units, p.property_id = w.property_id
      from room_type_part x join room_type w on w.id = x.whole_id join room_type p on p.id = x.part_id
    union all
    select t.whole_id, x.part_id, t.units * x.units, t.inside and p.property_id = w.property_id
      from takes t join room_type_part x on x.whole_id = t.part_id
        join room_type w on w.id = t.whole_id join room_type p on p.id = x.part_id)
  select whole_id, (sum(units) filter (where not exists (select 1 from room_type_part x where x.whole_id = takes.part_id)))::int
    from takes group by whole_id having bool_and(inside))`;

/**
 * `rooms_in(n)`: the same as one value, after `WHOLES`, to look a room type up with `roomsIn`. A
 * join would search the list again for every night of a large portfolio.
 */
export const ROOMS_IN = sql`rooms_in as materialized (select coalesce(jsonb_object_agg(id::text, rooms), '{}'::jsonb) as n from whole)`;
/** How many rooms one night in the room type of this column is. */
export const roomsIn = (roomTypeId: string) =>
  sql`coalesce(((select n from rooms_in)->>(${sql.raw(roomTypeId)}::text))::int, 1)`;

/**
 * A number per listing and day (`property_id`, `date`, `n`) as one value, to look a day up with
 * `onDay`. Joined instead, the database adds all of them up again for every day of every listing:
 * under row level security it expects one row where there are thousands.
 */
export const byDay = (name: string, rows: SQL) =>
  sql`${sql.raw(name)} as materialized (select jsonb_object_agg(x.property_id || ' ' || x.date, x.n) as by_day from (${rows}) x)`;
/** What `byDay` holds for the listing and day of this row; 0 when it holds nothing. */
export const onDay = (name: string, row: string) =>
  sql`coalesce(((select by_day from ${sql.raw(name)})->>(${sql.raw(row)}.property_id || ' ' || ${sql.raw(row)}.date))::bigint, 0)`;

/** Reasons a closed unit is not a room to sell; an owner in their own flat is (spec 11 §11.1). */
const REPAIRS = sql`('maintenance', 'renovation')`;

/**
 * `rooms(property_id, date, available)`: how many rooms there were to sell. One definition for the
 * reports, the snapshots, Today and the year view, so two screens never disagree. Put it after
 * `with`; it brings `whole` along. `closed` says which closed units are left out.
 *
 * Nights sold through a listing elsewhere are left out: `taken` on the calendar, less what the
 * property itself sold or closed through one of its own wholes.
 */
export const roomsPerNight = (o: {
  /** Which properties, on `p`. */
  where: ReturnType<typeof sql>;
  from: string;
  /** Last night, included. */
  to: string;
  closed: "repairs" | "all";
}) => sql`${WHOLES},
  asked as (select p.id from property p where ${o.where}),
  night as (select generate_series(${o.from}::date, ${o.to}::date, interval '1 day')::date as date),
  there as (select a.id as property_id, n.date, coalesce(sum(rt.count_of_rooms) filter (where rt.archived_at is null or rt.archived_at::date > n.date), 0) as n
    from asked a cross join night n left join room_type rt on rt.property_id = a.id and rt.id not in (select id from whole) group by 1, 2),
  blocked as (select distinct b.property_id, g::date as date, coalesce(b.unit_id, b.id) as unit, w.rooms, b.reason in ${REPAIRS} as repair
    from unit_block b left join whole w on w.id = b.room_type_id
      cross join lateral generate_series(greatest(b.date_from, ${o.from}::date), least(b.date_to - 1, ${o.to}::date), interval '1 day') g
    where b.property_id in (select id from asked) and b.reduces_availability and b.cancelled_at is null and b.date_from <= ${o.to} and b.date_to > ${o.from}),
  ${byDay("closed", sql`select property_id, date, count(distinct unit) as n from blocked where rooms is null ${o.closed === "all" ? sql`` : sql`and repair`} group by 1, 2`)},
  ${byDay(
    "taken",
    sql`select a.property_id, a.date, sum(a.taken) as n from availability_day a
    where a.taken > 0 and a.property_id in (select id from asked) and a.date between ${o.from} and ${o.to} and a.room_type_id not in (select id from whole) group by 1, 2`,
  )},
  ${byDay(
    "own",
    sql`select property_id, date, sum(rooms) as n from (
      select d.property_id, d.date, w.rooms from booking_room_day d join whole w on w.id = d.room_type_id
        where d.property_id in (select id from asked) and d.status = 'confirmed' and d.date between ${o.from} and ${o.to}
      ${o.closed === "all" ? sql`` : sql`union all select property_id, date, rooms from blocked where rooms is not null and not repair`}
    ) y group by 1, 2`,
  )},
  rooms as (select t.property_id, t.date,
      greatest(0, t.n - ${onDay("closed", "t")} - greatest(0, ${onDay("taken", "t")} - ${onDay("own", "t")}))::int as available
    from there t)`;
