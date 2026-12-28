import { sql, type SQL } from "drizzle-orm";
import {
  channelKey,
  LocalDate,
  nightRules,
  parsePricingDefaults,
  takenRuns,
  type NightLeft,
  type NightRules,
  type PlacedStay,
  type PriceRounding,
  type PricingDefaults,
  type RestrictionValues,
  type RuleBasis,
  type SmartPricingMode,
  type SyncState,
} from "@pms/core";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { comesSql } from "./absent.js";
import { loadFamilies } from "./inventory.js";
import { SPENT_ELSEWHERE } from "./moves.js";

/** Compact wire format for the grid (CAL-7): one array per cell. */
export type RateCellWire = [
  date: string,
  values: RestrictionValues,
  state: SyncState,
  version: number,
  /** Only on a night the price rules changed or a person keeps: why it costs what it costs. */
  rules?: NightRules,
];
export type AvailCellWire = [date: string, available: number, state: SyncState, version: number];

export interface GridRatePlan {
  id: string;
  title: string;
  parentRatePlanId: string | null;
  cells: RateCellWire[];
}
export interface GridRoomType {
  id: string;
  title: string;
  countOfRooms: number;
  isSystemManaged: boolean;
  cells: AvailCellWire[];
  ratePlans: GridRatePlan[];
}
export interface GridProperty {
  id: string;
  title: string;
  kind: string;
  currency: string;
  state: string;
  groups: string[];
  /** The listing's main photo (its own library first, else the content an import kept). */
  photoUrl: string | null;
  /** The address's city, for the row's subtitle. */
  city: string | null;
  /** Channels with an active connection (`airbnb`, `booking_com`...), so a night can say what each guest sees. */
  channels: string[];
  /** Per-channel markup and rounding (spec 06 §6.6). */
  pricing: { markupBps: PricingDefaults["markupBps"]; rounding: PriceRounding };
  /** Smart pricing on this listing (spec 06 §6.5): off, only suggesting, or pricing by itself. */
  smartPricing: { mode: SmartPricingMode; holdHours: number | null };
  /** Private notes on nights in the range, keyed `${ratePlanId}|${date}`. */
  notes: Record<string, string>;
  roomTypes: GridRoomType[];
}

export interface GridQuery {
  dateFrom: string;
  dateTo: string;
  propertyIds?: string[];
  groupId?: string;
}

/**
 * Portfolio grid loader: three queries regardless of portfolio size, assembled
 * in memory. Row order is stable (title, id) so the client can key on it.
 */
export async function loadGrid(tx: Tx, q: GridQuery): Promise<GridProperty[]> {
  const filter = q.propertyIds?.length
    ? sql`and p.id in (${sql.join(
        q.propertyIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : q.groupId
      ? sql`and exists (select 1 from property_group_membership m where m.property_id = p.id and m.group_id = ${q.groupId})`
      : sql``;
  const props = await rawRows<{
    id: string;
    title: string;
    kind: string;
    currency: string;
    state: string;
    groups: string[] | null;
    photo_url: string | null;
    city: string | null;
    pricing: unknown;
    notes: Record<string, string> | null;
    channels: string[] | null;
    smart_mode: SmartPricingMode | null;
    hold_hours: number | null;
  }>(
    tx,
    sql`select p.id, p.title, p.kind, p.currency, p.state,
      nullif(p.address->>'city', '') as city, p.settings->'pricing' as pricing,
      (select jsonb_object_agg(n.key, n.value) from jsonb_each_text(coalesce(p.settings->'nightNotes', '{}'::jsonb)) n
        where split_part(n.key, '|', 2) between ${q.dateFrom} and ${q.dateTo}) as notes,
      (select array_agg(distinct c.adapter_code) from channel_connection c where c.property_id = p.id and c.archived_at is null and c.is_active) as channels,
      (select array_agg(g.name order by g.name) from property_group g join property_group_membership m on m.group_id = g.id where m.property_id = p.id) as groups,
      coalesce(
        (select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
        p.settings #>> '{content,photos,0}'
      ) as photo_url, y.mode as smart_mode, y.hold_hours
      from property p left join yield_settings y on y.property_id = p.id where p.archived_at is null and p.state <> 'archived' ${filter} order by p.title, p.id`,
  );
  if (props.length === 0) return [];
  const ids = sql.join(
    props.map((p) => sql`${p.id}`),
    sql`, `,
  );
  const rts = await rawRows<{
    id: string;
    property_id: string;
    title: string;
    count_of_rooms: number;
    is_system_managed: boolean;
  }>(
    tx,
    sql`select id, property_id, title, count_of_rooms, is_system_managed from room_type where property_id in (${ids}) and archived_at is null order by title, id`,
  );
  const rps = await rawRows<{
    id: string;
    room_type_id: string;
    title: string;
    parent_rate_plan_id: string | null;
  }>(
    tx,
    sql`select id, room_type_id, title, parent_rate_plan_id from rate_plan where property_id in (${ids}) and archived_at is null order by (parent_rate_plan_id is not null), title, id`,
  );
  const rateCells = await rawRows<{
    rate_plan_id: string;
    date: string;
    values: RestrictionValues;
    sync_state: SyncState;
    version: number;
    rules: RuleBasis | null;
  }>(
    tx,
    sql`select rate_plan_id, date::text, values, sync_state, version, rules from rate_day where property_id in (${ids}) and date between ${q.dateFrom} and ${q.dateTo} order by rate_plan_id, date`,
  );
  const availCells = await rawRows<{
    room_type_id: string;
    date: string;
    available: number;
    sync_state: SyncState;
    version: number;
  }>(
    tx,
    sql`select room_type_id, date::text, available, sync_state, version from availability_day where property_id in (${ids}) and date between ${q.dateFrom} and ${q.dateTo} order by room_type_id, date`,
  );
  const rateByPlan = new Map<string, RateCellWire[]>();
  for (const c of rateCells) {
    const why = nightRules(c.rules);
    const cell: RateCellWire = why
      ? [c.date, c.values, c.sync_state, c.version, why]
      : [c.date, c.values, c.sync_state, c.version];
    const cells = rateByPlan.get(c.rate_plan_id);
    if (cells) cells.push(cell);
    else rateByPlan.set(c.rate_plan_id, [cell]);
  }
  const availByRt = new Map<string, AvailCellWire[]>();
  for (const c of availCells)
    availByRt.set(c.room_type_id, [
      ...(availByRt.get(c.room_type_id) ?? []),
      [c.date, c.available, c.sync_state, c.version],
    ]);
  const plansByRt = new Map<string, GridRatePlan[]>();
  for (const r of rps)
    plansByRt.set(r.room_type_id, [
      ...(plansByRt.get(r.room_type_id) ?? []),
      {
        id: r.id,
        title: r.title,
        parentRatePlanId: r.parent_rate_plan_id,
        cells: rateByPlan.get(r.id) ?? [],
      },
    ]);
  const rtByProp = new Map<string, GridRoomType[]>();
  for (const r of rts)
    rtByProp.set(r.property_id, [
      ...(rtByProp.get(r.property_id) ?? []),
      {
        id: r.id,
        title: r.title,
        countOfRooms: r.count_of_rooms,
        isSystemManaged: r.is_system_managed,
        cells: availByRt.get(r.id) ?? [],
        ratePlans: plansByRt.get(r.id) ?? [],
      },
    ]);
  return props.map((p) => ({
    id: p.id,
    title: p.title,
    kind: p.kind,
    currency: p.currency,
    state: p.state,
    groups: p.groups ?? [],
    photoUrl: p.photo_url,
    city: p.city,
    channels: [...new Set((p.channels ?? []).map((c) => channelKey(c)))].sort(),
    pricing: (({ markupBps, rounding }) => ({ markupBps, rounding }))(
      parsePricingDefaults(p.pricing),
    ),
    smartPricing: { mode: p.smart_mode ?? "off", holdHours: p.smart_mode ? p.hold_hours : null },
    notes: p.notes ?? {},
    roomTypes: rtByProp.get(p.id) ?? [],
  }));
}

/** A stay drawn as a bar across its nights (CAL-2a), and a block drawn as hatched nights. */
export interface GridStay {
  bookingId: string;
  bookingRoomId: string;
  propertyId: string;
  roomTypeId: string | null;
  /** First night. */
  from: string;
  /** Departure: the night before it is the last one (half-open, rule 5). */
  to: string;
  guest: string;
  otaName: string | null;
}
export interface GridBlock {
  propertyId: string;
  roomTypeId: string;
  from: string;
  /** Exclusive. */
  to: string;
  reason: string;
}
/** Nights others took: the same rooms, sold or closed under another name (spec 06 §6.2a). */
export interface GridTaken {
  propertyId: string;
  roomTypeId: string;
  from: string;
  /** Exclusive. */
  to: string;
  /** Where the stays and blocks are that took them. */
  places: Array<{
    propertyTitle: string;
    roomTypeTitle: string;
    /** Another room of the same property. */
    nextDoor: boolean;
  }>;
  /** How many stays and blocks it is. */
  count: number;
  /** The one it is, when it is only one; a block has a reason and no booking. */
  only: {
    bookingId: string | null;
    bookingRoomId: string | null;
    guest: string;
    reason: string | null;
  } | null;
}
export interface GridStays {
  stays: GridStay[];
  blocks: GridBlock[];
  taken: GridTaken[];
}

/**
 * What overlaps a range, for the bars on the calendar: the bookings and unit blocks of these
 * listings, and what other listings with the same rooms sold. Names come from the room's guest
 * list (what the channel sent), the same source the room rack and the arrivals board read under
 * `booking:read`.
 */
export async function loadStays(
  tx: Tx,
  q: { dateFrom: string; dateTo: string; propertyIds: readonly string[] },
): Promise<GridStays> {
  if (q.propertyIds.length === 0) return { stays: [], blocks: [], taken: [] };
  const here = sql`property_id = any(${uuids(q.propertyIds)})`;
  return {
    stays: await staysIn(tx, q, here),
    blocks: await blocksIn(tx, q, here),
    taken: await takenByOthers(tx, q),
  };
}

interface Nights {
  dateFrom: string;
  dateTo: string;
}

// who has the nights is looked up stay by stay: joined, Postgres counts them all again for every
// booking of the organization as soon as its statistics are not of today (spec 13 §13.7)
const staysIn = (tx: Tx, q: Nights, where: SQL): Promise<GridStay[]> =>
  rawRows<GridStay>(
    tx,
    sql`select b.id as "bookingId", br.id as "bookingRoomId", at.property_id as "propertyId", at.room_type_id as "roomTypeId",
        at."from"::text, at."to"::text, b.ota_name as "otaName",
        trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', '')) as guest
      from (select * from (
          select r.id, o.property_id, r.room_type_id, coalesce(r.here_since, r.checkin_date) as "from", r.checkout_date as "to"
            from booking_room r join booking o on o.id = r.booking_id
          -- a guest who was moved slept here before
          union all select e.booking_room_id, e.property_id, e.room_type_id, e."from", e."to" from ${SPENT_ELSEWHERE} e) x
        where ${where} and "to" > ${q.dateFrom} and "from" <= ${q.dateTo} offset 0) at
        cross join lateral (select r.id, r.booking_id, r.guest_names from booking_room r where r.id = at.id offset 0) br
        cross join lateral (select o.id, o.status, o.ota_name from booking o where o.id = br.booking_id offset 0) b
      where b.status <> 'cancelled' and ${comesSql()}
      order by at."from", b.id`,
  );

const blocksIn = (tx: Tx, q: Nights, where: SQL): Promise<GridBlock[]> =>
  rawRows<GridBlock>(
    tx,
    sql`select property_id as "propertyId", room_type_id as "roomTypeId", date_from::text as "from", date_to::text as "to", reason
      from unit_block where ${where} and cancelled_at is null
        and date_to > ${q.dateFrom} and date_from <= ${q.dateTo}
      order by date_from`,
  );

/** For every listing that shares rooms, the nights the others took from it. */
async function takenByOthers(
  tx: Tx,
  q: Nights & { propertyIds: readonly string[] },
): Promise<GridTaken[]> {
  const linked = await rawRows<{ id: string }>(
    tx,
    sql`select rt.id from room_type rt where rt.property_id = any(${uuids(q.propertyIds)}) and rt.archived_at is null
        and exists (select 1 from room_type_part x where x.whole_id = rt.id or x.part_id = rt.id)`,
  );
  if (linked.length === 0) return [];
  const { members, parts } = await loadFamilies(
    tx,
    linked.map((r) => r.id),
  );
  const types = sql`room_type_id = any(${uuids(members.map((m) => m.id))})`;
  const nights = await rawRows<NightLeft>(
    tx,
    sql`select room_type_id as "roomTypeId", date::text, taken, overbooked from availability_day
      where ${types} and date between ${q.dateFrom} and ${q.dateTo} and (taken > 0 or overbooked > 0)`,
  );
  if (nights.length === 0) return [];
  const there = new Map<string, NonNullable<GridTaken["only"]> & PlacedStay>();
  const put = (
    x: { roomTypeId: string | null; from: string; to: string },
    id: string,
    only: NonNullable<GridTaken["only"]>,
  ) => {
    if (!x.roomTypeId) return;
    there.set(id, { ...only, id, roomTypeId: x.roomTypeId, nights: nightsWithin(x, q) });
  };
  for (const s of await staysIn(tx, q, types))
    put(s, `${s.bookingRoomId}|${s.from}`, {
      bookingId: s.bookingId,
      bookingRoomId: s.bookingRoomId,
      guest: s.guest,
      reason: null,
    });
  for (const [i, b] of (await blocksIn(tx, q, sql`${types} and reduces_availability`)).entries())
    put(b, `block|${String(i)}`, {
      bookingId: null,
      bookingRoomId: null,
      guest: "",
      reason: b.reason,
    });
  const byId = new Map(members.map((m) => [m.id, m]));
  return linked.flatMap(({ id }) => {
    const mine = byId.get(id)!;
    return takenRuns({ id, parts, nights: everyNight(id, nights), stays: [...there.values()] }).map(
      (run) => {
        const by = run.by.map((x) => there.get(x)!);
        const one = by.length === 1 ? by[0]! : null;
        return {
          propertyId: mine.propertyId,
          roomTypeId: id,
          from: run.from,
          to: run.to,
          places: [...new Set(by.map((x) => x.roomTypeId))].map((type) => {
            const m = byId.get(type)!;
            return {
              propertyTitle: m.propertyTitle,
              roomTypeTitle: m.title,
              nextDoor: m.propertyId === mine.propertyId,
            };
          }),
          count: by.length,
          only: one && {
            bookingId: one.bookingId,
            bookingRoomId: one.bookingRoomId,
            guest: one.guest,
            reason: one.reason,
          },
        };
      },
    );
  });
}

/** `id` itself on every night anything is short on, which is all a run looks at. */
function everyNight(id: string, nights: readonly NightLeft[]): NightLeft[] {
  const own = new Set(nights.filter((n) => n.roomTypeId === id).map((n) => n.date));
  return [
    ...nights,
    ...[...new Set(nights.map((n) => n.date))]
      .filter((date) => !own.has(date))
      .map((date) => ({ roomTypeId: id, date, taken: 0, overbooked: 0 })),
  ];
}

function nightsWithin(x: { from: string; to: string }, q: Nights): string[] {
  const out: string[] = [];
  const end = LocalDate.parse(x.to);
  for (
    let d = LocalDate.parse(x.from < q.dateFrom ? q.dateFrom : x.from);
    d.isBefore(end) && d.toString() <= q.dateTo;
    d = d.plusDays(1)
  )
    out.push(d.toString());
  return out;
}

/**
 * Private notes on nights: what a manager wants the team to know about a date ("owner's
 * cousin may ask"). Kept with the property, keyed by plan and night; an empty body removes
 * the note. One statement, so two people noting different nights never lose each other's.
 */
export async function saveNightNotes(
  tx: Tx,
  propertyId: string,
  notes: ReadonlyArray<{ ratePlanId: string; date: string; body: string }>,
): Promise<void> {
  if (notes.length === 0) return;
  const set: Record<string, string> = {};
  const drop: string[] = [];
  for (const n of notes) {
    const key = `${n.ratePlanId}|${n.date}`;
    if (n.body.trim()) set[key] = n.body.trim().slice(0, 500);
    else drop.push(key);
  }
  const dropKeys = drop.length
    ? sql`array[${sql.join(
        drop.map((d) => sql`${d}`),
        sql`, `,
      )}]::text[]`
    : sql`'{}'::text[]`;
  await tx.execute(sql`update property set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{nightNotes}',
      (coalesce(settings->'nightNotes', '{}'::jsonb) || ${JSON.stringify(set)}::jsonb) - ${dropKeys}), updated_at = now()
    where id = ${propertyId}`);
}

export interface CellEdit {
  ratePlanId: string;
  date: string;
  values: RestrictionValues;
  expectedVersion?: number;
}

export type CellEditOutcome =
  | { ok: true; ratePlanId: string; date: string; version: number }
  | {
      ok: false;
      ratePlanId: string;
      date: string;
      reason: "conflict" | "missing";
      current?: { values: RestrictionValues; version: number; updatedBy: string | null };
    };

/**
 * CAL-5: an edit carrying `expectedVersion` fails with both values when the
 * cell moved since load. Never a silent last-write-wins.
 */
export async function checkCellVersions(
  tx: Tx,
  edits: readonly CellEdit[],
): Promise<CellEditOutcome[]> {
  const out: CellEditOutcome[] = [];
  for (const e of edits) {
    const [row] = await rawRows<{
      values: RestrictionValues;
      version: number;
      updated_by: string | null;
    }>(
      tx,
      sql`select values, version, updated_by from rate_day where rate_plan_id = ${e.ratePlanId} and date = ${e.date}`,
    );
    if (!row) {
      out.push({ ok: false, ratePlanId: e.ratePlanId, date: e.date, reason: "missing" });
      continue;
    }
    if (e.expectedVersion !== undefined && row.version !== e.expectedVersion) {
      out.push({
        ok: false,
        ratePlanId: e.ratePlanId,
        date: e.date,
        reason: "conflict",
        current: { values: row.values, version: row.version, updatedBy: row.updated_by },
      });
      continue;
    }
    out.push({ ok: true, ratePlanId: e.ratePlanId, date: e.date, version: row.version + 1 });
  }
  return out;
}

/** Cells whose sync state changed since a point in time, for the realtime channel (CAL-3). */
export async function cellStatesSince(
  tx: Tx,
  propertyIds: readonly string[],
  since: string,
): Promise<
  Array<{
    kind: "rate" | "availability";
    id: string;
    date: string;
    state: SyncState;
    version: number;
    value: unknown;
    /** Why a rate costs what it costs, when the price rules or a person had a say (spec 06 §6.5). */
    rules?: NightRules;
    updatedAt: string;
  }>
> {
  if (propertyIds.length === 0) return [];
  const ids = sql.join(
    propertyIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rate = await rawRows<{
    id: string;
    date: string;
    state: SyncState;
    version: number;
    value: unknown;
    rules: RuleBasis | null;
    updated_at: string;
  }>(
    tx,
    sql`select rate_plan_id as id, date::text, sync_state as state, version, values as value, rules, greatest(updated_at, coalesce(synced_at, updated_at)) as updated_at
      from rate_day where property_id in (${ids}) and greatest(updated_at, coalesce(synced_at, updated_at)) > ${since} order by updated_at limit 5000`,
  );
  const avail = await rawRows<{
    id: string;
    date: string;
    state: SyncState;
    version: number;
    value: unknown;
    updated_at: string;
  }>(
    tx,
    sql`select room_type_id as id, date::text, sync_state as state, version, available as value, greatest(updated_at, coalesce(synced_at, updated_at)) as updated_at
      from availability_day where property_id in (${ids}) and greatest(updated_at, coalesce(synced_at, updated_at)) > ${since} order by updated_at limit 5000`,
  );
  return [
    ...rate.map((r) => {
      const rules = nightRules(r.rules);
      return {
        kind: "rate" as const,
        id: r.id,
        date: r.date,
        state: r.state,
        version: r.version,
        value: r.value,
        ...(rules ? { rules } : {}),
        updatedAt: r.updated_at,
      };
    }),
    ...avail.map((r) => ({
      kind: "availability" as const,
      id: r.id,
      date: r.date,
      state: r.state,
      version: r.version,
      value: r.value,
      updatedAt: r.updated_at,
    })),
  ];
}

/** Median rate over the last 90 days for the BULK-4 guard rail. */
export async function medianRate(
  tx: Tx,
  propertyId: string,
  today: string,
): Promise<number | undefined> {
  const [r] = await rawRows<{ m: number | null }>(
    tx,
    sql`select percentile_cont(0.5) within group (order by (rd.values->>'rate')::numeric) as m from rate_day rd
      join rate_plan rp on rp.id = rd.rate_plan_id and rp.parent_rate_plan_id is null
      where rd.property_id = ${propertyId} and rd.date between ${today}::date - 90 and ${today}::date and rd.values ? 'rate'`,
  );
  return r?.m == null ? undefined : Number(r.m);
}
