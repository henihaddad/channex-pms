import { sql } from "drizzle-orm";
import {
  byText,
  countsAs,
  doubleBookings,
  type EntryKind,
  type EntryOutcome,
  type RoomTypePart,
} from "@pms/core";
import { dayThere, todayThere } from "../moments.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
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
  const gone = await rawRows<{ id: string }>(
    tx,
    sql`delete from room_type_part where whole_id = ${wholeId} ${ids.length > 0 ? sql`and part_id <> all(${uuids(ids)})` : sql``} returning part_id as id`,
  );
  for (const p of parts)
    await tx.execute(
      sql`insert into room_type_part (org_id, whole_id, part_id, units, created_by) values (${orgId}, ${wholeId}, ${p.partId}, ${p.units}, ${by})
          on conflict (whole_id, part_id) do update set units = excluded.units`,
    );
  // the figures of their places are worked out anew (spec 11 §11.5)
  await tx.execute(
    sql`update room_type set updated_at = now() where id = any(${uuids([wholeId, ...ids, ...gone.map((g) => g.id)])})`,
  );
}

/** What the calendar says is left to sell, per type and night, from `from` on. */
export async function availableAhead(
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

/**
 * One at a time for a place and for every other one that sells the same rooms: whoever changes what
 * is sold, held or blocked there waits here for the other to finish, and only then reads (spec 05
 * §5.4.2). Without it two bookings in the same second each count without the other, and two people
 * dragging bookings are both told room 3 is free. Held until the transaction ends; it blocks
 * neither reading nor a booking that only has to be written down.
 *
 * Places are taken in one order, so two callers never wait for each other; somebody who touches
 * several places asks for all of them at once.
 */
export async function lockPlaces(tx: Tx, propertyIds: readonly string[]): Promise<void> {
  const held = new Set<string>();
  for (;;) {
    // linking and unlinking takes these locks too: once we have them, look again who is family
    const missing = (await linkedPlaces(tx, propertyIds)).filter((id) => !held.has(id));
    if (missing.length === 0) return;
    await tx.execute(
      sql`select 1 from property where id = any(${uuids(missing)}) order by id for no key update`,
    );
    for (const id of missing) held.add(id);
  }
}

/** The same for somebody who knows the room types only. */
export async function lockInventory(tx: Tx, roomTypeIds: readonly string[]): Promise<void> {
  if (roomTypeIds.length === 0) return;
  const places = await rawRows<{ id: string }>(
    tx,
    sql`select distinct property_id as id from room_type where id = any(${uuids(roomTypeIds)})`,
  );
  await lockPlaces(
    tx,
    places.map((p) => p.id),
  );
}

/**
 * The same for somebody who is about to change a booking: the second one to press waits here, and
 * then reads what the first one did.
 */
export async function lockStay(tx: Tx, bookingId: string): Promise<void> {
  const types = await rawRows<{ id: string }>(
    tx,
    sql`select distinct room_type_id as id from booking_room where booking_id = ${bookingId} and room_type_id is not null`,
  );
  await lockInventory(
    tx,
    types.map((t) => t.id),
  );
}

/** These places and every other one with a listing of the same rooms. */
export async function linkedPlaces(tx: Tx, propertyIds: readonly string[]): Promise<string[]> {
  const rows = await rawRows<{ id: string }>(
    tx,
    sql`with recursive family(id) as (
        select x.id from (select whole_id as id from room_type_part union select part_id from room_type_part) x
          join room_type rt on rt.id = x.id where rt.property_id = any(${uuids(propertyIds)})
        union
        select case when p.whole_id = f.id then p.part_id else p.whole_id end
          from family f join room_type_part p on p.whole_id = f.id or p.part_id = f.id)
      select unnest(${uuids(propertyIds)}) as id
      union select rt.property_id from family f join room_type rt on rt.id = f.id order by 1`,
  );
  return rows.map((r) => r.id);
}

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
export const typesAhead = (tx: Tx, nowIso: string): Promise<Array<{ id: string; today: string }>> =>
  rawRows(
    tx,
    sql`select rt.id, ${todayThere(nowIso)}::text as today from room_type rt join property p on p.id = rt.property_id
        where rt.archived_at is null
          and exists (select 1 from availability_day a where a.room_type_id = rt.id and a.date >= ${todayThere(nowIso)}) order by rt.id`,
  );

// ---- double bookings (spec 06 §6.2b) --------------------------------------------------------------

interface Clashing {
  propertyId: string;
  propertyTitle: string;
  roomTypeId: string;
  roomTypeTitle: string;
  arrivalDate: string;
  departureDate: string;
}
/** One room of a booking that wants a place somebody else has, or that is closed. */
export interface ClashingStay extends Clashing {
  bookingId: string;
  bookingRoomId: string;
  otaName: string;
  /** When the guest booked, as the channel tells it. */
  bookedAt: string;
  link: null;
}
/**
 * A guest in the calendar of a linked site who wants one (spec 06 §6.7a). Their nights are all that
 * is known of them, and only that site can move them or let them go.
 */
export interface ClashingGuest extends Clashing {
  bookingId: null;
  /** The range in that calendar. */
  entryId: string;
  /** When it was first seen there. */
  bookedAt: string;
  link: { id: string; name: string };
}

export interface DoubleBookingRow {
  /** The same as long as the same stays are involved, whichever nights are still to come. */
  key: string;
  kind: "stays" | "closed";
  nights: string[];
  by: number;
  /** Who booked first comes first. */
  stays: Array<ClashingStay | ClashingGuest>;
  /** Rooms (`bookingRoomId`) that solve it when moved elsewhere on their own. */
  solvedBy: string[];
}

/**
 * Every double booking still ahead: a night is over when it is over at the place, not on a server.
 * Costs one look at an empty index when there is none.
 */
export async function loadDoubleBookings(tx: Tx, nowIso: string): Promise<DoubleBookingRow[]> {
  const short = await rawRows<{ id: string; today: string }>(
    tx,
    sql`select distinct a.room_type_id as id, ${todayThere(nowIso)}::text as today from availability_day a join property p on p.id = a.property_id
        where a.overbooked > 0 and a.date >= ${todayThere(nowIso)} order by 1`,
  );
  const seen = new Set<string>();
  const out: DoubleBookingRow[] = [];
  for (const { id, today } of short) {
    if (seen.has(id)) continue;
    const family = await loadFamily(tx, id);
    for (const m of family.members) seen.add(m.id);
    out.push(...(await clashesIn(tx, family, today)));
  }
  return out.sort((a, b) => a.nights[0]!.localeCompare(b.nights[0]!));
}

async function clashesIn(
  tx: Tx,
  family: InventoryFamily,
  from: string,
): Promise<DoubleBookingRow[]> {
  const types = uuids(family.members.map((m) => m.id));
  const places = uuids([...new Set(family.members.map((m) => m.propertyId))]);
  const booked = await rawRows<ClashingStay & { nights: string[] }>(
    tx,
    sql`select br.booking_id as "bookingId", br.id as "bookingRoomId", rt.property_id as "propertyId", p.title as "propertyTitle",
        rt.id as "roomTypeId", rt.title as "roomTypeTitle", br.checkin_date::text as "arrivalDate", br.checkout_date::text as "departureDate",
        coalesce(b.ota_name, '') as "otaName", ${BOOKED_AT_ISO} as "bookedAt", null as link,
        d.nights
      from (select booking_room_id, array_agg(date::text order by date) as nights from booking_room_day
              where property_id = any(${places}) and date >= ${from}
                and room_type_id = any(${types}) and status = 'confirmed'
                and not exists (select 1 from stay_state ss where ss.booking_room_id = booking_room_day.booking_room_id and ss.state = 'no_show') group by 1) d
        join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id
        join room_type rt on rt.id = br.room_type_id join property p on p.id = rt.property_id`,
  );
  const last = sql`last as (select max(date) as d from availability_day where room_type_id = any(${types}) and overbooked > 0)`;
  const elsewhere = await rawRows<
    ClashingGuest & { nights: string[]; kind: EntryKind; outcome: EntryOutcome }
  >(
    tx,
    sql`with ${last}
      select null as "bookingId", e.id as "entryId", rt.property_id as "propertyId", p.title as "propertyTitle",
        rt.id as "roomTypeId", rt.title as "roomTypeTitle", e.date_from::text as "arrivalDate", e.date_to::text as "departureDate",
        ${isoAt(sql`e.first_seen_at`)} as "bookedAt", jsonb_build_object('id', l.id, 'name', l.name) as link, e.kind, e.outcome,
        (select jsonb_agg(g::date::text order by g) from generate_series(greatest(b.date_from, ${from}::date), least(b.date_to - 1, last.d), interval '1 day') g) as nights
      from last, unit_block b join calendar_link_entry e on e.block_id = b.id join calendar_link l on l.id = e.link_id
        join room_type rt on rt.id = b.room_type_id join property p on p.id = rt.property_id
      where b.property_id = any(${places}) and b.room_type_id = any(${types}) and b.calendar_link_id is not null
        and b.cancelled_at is null and b.date_to > ${from} and b.date_from <= last.d`,
  );
  const guests = elsewhere.flatMap(({ kind, outcome, ...g }) =>
    countsAs(kind, outcome) === "guest" ? [g] : [],
  );
  // nights a linked site keeps closed take only what is left, so nobody is ever one too many there
  const closed = await rawRows<{ roomTypeId: string; date: string; units: number }>(
    tx,
    sql`with ${last}
      select x.id as "roomTypeId", x.date::text, count(*)::int as units from (
        select b.room_type_id as id, g::date as date, coalesce(b.unit_id, b.id) as unit from unit_block b, last,
            generate_series(greatest(b.date_from, ${from}::date), least(b.date_to - 1, last.d), interval '1 day') g
          where b.room_type_id = any(${types}) and b.reduces_availability and b.cancelled_at is null and b.date_to > ${from}
            and b.calendar_link_id is null
        union
        select u.room_type_id, g::date, u.id from unit u, last, generate_series(${from}::date, last.d, interval '1 day') g
          where u.room_type_id = any(${types}) and u.status = 'out_of_order' and u.archived_at is null) x group by 1, 2`,
  );
  const idOf = (s: ClashingStay | ClashingGuest): string => (s.link ? s.entryId : s.bookingRoomId);
  const all = [...booked, ...guests].sort(
    (a, b) => byText(a.bookedAt, b.bookedAt) || byText(idOf(a), idOf(b)),
  );
  const byId = new Map(all.map((s) => [idOf(s), s]));
  return doubleBookings({
    types: family.members,
    parts: family.parts,
    stays: all.map((s) => ({ id: idOf(s), roomTypeId: s.roomTypeId, nights: s.nights })),
    closed,
  }).map((f) => {
    const those = f.stayIds.map((id) => byId.get(id)!);
    return {
      key: keyOf(those),
      kind: f.kind,
      nights: f.nights,
      by: f.by,
      stays: those.map(({ nights: _, ...stay }) => stay),
      // nobody here can move a guest of another site
      solvedBy: f.solvedBy.filter((id) => byId.get(id)?.link === null),
    };
  });
}

/**
 * The bookings by the random end of their ids: short enough for an index with twenty of them. A
 * guest in a linked calendar goes by the calendar, because some sites write a guest anew at every
 * reading; two of those and no booking here are known by nothing else than their nights.
 */
function keyOf(stays: ReadonlyArray<ClashingStay | ClashingGuest>): string {
  const here = stays.some((s) => s.link === null);
  const ids = [
    ...new Set(stays.map((s) => (s.link ? (here ? s.link.id : s.entryId) : s.bookingId))),
  ].sort();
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
export const WHOLES = sql`whole(id, rooms) as materialized (
  with recursive takes(whole_id, part_id, units, inside) as (
    select x.whole_id, x.part_id, x.units, p.property_id = w.property_id
      from room_type_part x join room_type w on w.id = x.whole_id join room_type p on p.id = x.part_id
    union all
    select t.whole_id, x.part_id, t.units * x.units, t.inside and p.property_id = w.property_id
      from takes t join room_type_part x on x.whole_id = t.part_id
        join room_type w on w.id = t.whole_id join room_type p on p.id = x.part_id)
  select whole_id, (sum(units) filter (where not exists (select 1 from room_type_part x where x.whole_id = takes.part_id)))::int
    from takes group by whole_id having bool_and(inside))`;

/** Reasons a closed unit is not a room to sell; an owner in their own flat is (spec 11 §11.1). */
const REPAIRS = sql`('maintenance', 'renovation')`;

/**
 * `rooms(property_id, date, available)`: how many rooms there were to sell. One definition for the
 * reports, the snapshots, Today and the year view, so two screens never disagree. Put it after
 * `with`; it brings `whole` along. `closed` says which closed units are left out.
 *
 * Nights sold through a listing elsewhere are left out: `taken` on the calendar, less what the
 * property itself sold or closed through one of its own wholes. So are the nights of a guest in the
 * calendar of a linked site (spec 06 §6.7a), as far as nobody here has that room: they were sold,
 * and what for is not known here. Nights such a site merely keeps closed count like the host's own.
 *
 * What takes from the rooms is added up with them, not joined to them: a database that doesn't know
 * its tables yet, that of a new installation, takes each part for one row and would go through all
 * of it again for every night.
 */
export const roomsPerNight = (o: {
  /** Which properties, on `p`. */
  where: ReturnType<typeof sql>;
  from: string;
  /** Last night, included. */
  to: string;
  closed: "repairs" | "all";
}) => sql`${WHOLES},
  asked as (select p.id, p.timezone from property p where ${o.where}),
  night as (select generate_series(${o.from}::date, ${o.to}::date, interval '1 day')::date as date),
  there as (select a.id as property_id, n.date, coalesce(sum(rt.count_of_rooms) filter (where rt.archived_at is null or ${dayThere(sql`rt.archived_at`, sql`a.timezone`)} > n.date), 0) as n
    from asked a cross join night n left join room_type rt on rt.property_id = a.id and rt.id not in (select id from whole) group by 1, 2),
  blocked as (select distinct b.property_id, g::date as date, coalesce(b.unit_id, b.id) as unit, w.rooms, b.reason in ${REPAIRS} as repair,
      b.room_type_id, b.calendar_link_id is not null as linked, coalesce(e.outcome in ('adds', 'clash') and e.kind <> 'closed', false) as guest
    from unit_block b left join whole w on w.id = b.room_type_id left join calendar_link_entry e on e.block_id = b.id
      cross join lateral generate_series(greatest(b.date_from, ${o.from}::date), least(b.date_to - 1, ${o.to}::date), interval '1 day') g
    where b.property_id in (select id from asked) and b.reduces_availability and b.cancelled_at is null and b.date_from <= ${o.to} and b.date_to > ${o.from}),
  closed as (select property_id, date, count(distinct unit) as n from blocked where rooms is null and not linked ${o.closed === "all" ? sql`` : sql`and repair`} group by 1, 2),
  elsewhere as (select b.property_id, b.date, sum(least(b.n, greatest(0, rt.count_of_rooms - (
        select count(*) from booking_room_day d where d.property_id = b.property_id and d.date = b.date and d.room_type_id = b.room_type_id and d.status = 'confirmed')))) as n
    from (select property_id, date, room_type_id, count(*) as n from blocked where rooms is null and linked ${o.closed === "all" ? sql`` : sql`and guest`} group by 1, 2, 3) b
      join room_type rt on rt.id = b.room_type_id group by 1, 2),
  taken as (select a.property_id, a.date, sum(a.taken) as n from availability_day a
    where a.taken > 0 and a.property_id in (select id from asked) and a.date between ${o.from} and ${o.to} and a.room_type_id not in (select id from whole) group by 1, 2),
  own as (select property_id, date, sum(rooms) as n from (
      select d.property_id, d.date, w.rooms from booking_room_day d join whole w on w.id = d.room_type_id
        where d.property_id in (select id from asked) and d.status = 'confirmed' and d.date between ${o.from} and ${o.to}
      ${o.closed === "all" ? sql`` : sql`union all select property_id, date, rooms from blocked where rooms is not null and not repair and not guest`}
    ) x group by 1, 2),
  rooms as (select property_id, date, greatest(0, sum(there) - sum(closed) - sum(elsewhere) - greatest(0, sum(taken) - sum(own)))::int as available
    from (select property_id, date, n as there, 0 as closed, 0 as elsewhere, 0 as taken, 0 as own from there
      union all select property_id, date, 0, n, 0, 0, 0 from closed
      union all select property_id, date, 0, 0, n, 0, 0 from elsewhere
      union all select property_id, date, 0, 0, 0, n, 0 from taken
      union all select property_id, date, 0, 0, 0, 0, n from own) x group by 1, 2)`;
