import { sql } from "drizzle-orm";
import {
  byCharacter,
  channelKey,
  markupsOnChannels,
  type PricingDefaults,
  type RestrictionValues,
  type SyncState,
} from "@pms/core";
import { rawRows, type Tx } from "../tenant.js";
import { TIED_LISTINGS } from "./availability.js";

/** Compact wire format for the grid (CAL-7): one array per cell. */
export type RateCellWire = [
  date: string,
  values: RestrictionValues,
  state: SyncState,
  version: number,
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
  /** What each channel adds to the price now, as it was sent there (spec 06 §6.6a). */
  pricing: { markupBps: PricingDefaults["markupBps"] };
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
    markups: Record<string, number | null> | null;
    notes: Record<string, string> | null;
    channels: string[] | null;
  }>(
    tx,
    sql`select p.id, p.title, p.kind, p.currency, p.state,
      nullif(p.address->>'city', '') as city,
      (select jsonb_object_agg(c.adapter_code, c.sent_markup_bps) from channel_connection c where c.property_id = p.id and c.archived_at is null and c.is_active) as markups,
      (select jsonb_object_agg(n.key, n.value) from jsonb_each_text(coalesce(p.settings->'nightNotes', '{}'::jsonb)) n
        where split_part(n.key, '|', 2) between ${q.dateFrom} and ${q.dateTo}) as notes,
      (select array_agg(distinct c.adapter_code) from channel_connection c where c.property_id = p.id and c.archived_at is null and c.is_active) as channels,
      (select array_agg(g.name order by g.name) from property_group g join property_group_membership m on m.group_id = g.id where m.property_id = p.id) as groups,
      coalesce(
        (select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
        p.settings #>> '{content,photos,0}'
      ) as photo_url
      from property p where p.archived_at is null and p.state <> 'archived' ${filter} order by p.title, p.id`,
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
  }>(
    tx,
    sql`select rate_plan_id, date::text, values, sync_state, version from rate_day where property_id in (${ids}) and date between ${q.dateFrom} and ${q.dateTo} order by rate_plan_id, date`,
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
  for (const c of rateCells)
    rateByPlan.set(c.rate_plan_id, [
      ...(rateByPlan.get(c.rate_plan_id) ?? []),
      [c.date, c.values, c.sync_state, c.version],
    ]);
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
    channels: [...new Set((p.channels ?? []).map((c) => channelKey(c)))].sort(byCharacter),
    pricing: { markupBps: markupsOnChannels(p.markups) },
    notes: p.notes ?? {},
    roomTypes: rtByProp.get(p.id) ?? [],
  }));
}

/** A stay drawn as a bar across its nights (CAL-2a), and a block drawn as hatched nights. */
export interface GridStay {
  /** Null for a guest another site's calendar told us about (spec 06 §6.7a): there is no booking to open. */
  bookingId: string | null;
  /** The calendar link that brought such a guest. */
  linkId: string | null;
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
  /**
   * The reason of a block; `combined`: taken because a listing it is combined with is; `quote`:
   * kept free for a guest who has an offer.
   */
  reason: string;
  /** The site whose calendar closed the nights; for `combined`, that other listing. */
  site?: string;
  /** For `quote`, the offer and the first name of whom it is for. */
  quoteId?: string;
  guest?: string | null;
}

/**
 * The bookings and unit blocks that overlap a range, for the bars on the calendar. Names
 * come from the room's guest list (what the channel sent), the same source the room rack
 * and the arrivals board read under `booking:read`.
 */
export async function loadStays(
  tx: Tx,
  q: { dateFrom: string; dateTo: string; propertyIds: readonly string[] },
): Promise<{ stays: GridStay[]; blocks: GridBlock[] }> {
  if (q.propertyIds.length === 0) return { stays: [], blocks: [] };
  const ids = sql.join(
    q.propertyIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const stays = await rawRows<GridStay>(
    tx,
    sql`select b.id as "bookingId", null::uuid as "linkId", b.property_id as "propertyId", br.room_type_id as "roomTypeId",
        br.checkin_date::text as "from", br.checkout_date::text as "to", b.ota_name as "otaName",
        trim(coalesce(br.guest_names->0->>'name', '') || ' ' || coalesce(br.guest_names->0->>'surname', '')) as guest
      from booking_room br join booking b on b.id = br.booking_id
      where b.property_id in (${ids}) and b.status <> 'cancelled'
        and br.checkout_date > ${q.dateFrom} and br.checkin_date <= ${q.dateTo}
      union all
      select null, l.id, l.property_id, l.room_type_id, e.date_from::text, e.date_to::text, l.name, ''
      from calendar_link_entry e join calendar_link l on l.id = e.link_id
      where l.property_id in (${ids}) and l.state <> 'removed' and e.gone_at is null
        and e.kind = 'stay' and e.outcome in ('adds', 'clash')
        and e.date_to > ${q.dateFrom} and e.date_from <= ${q.dateTo}
      order by "from", "bookingId", "linkId"`,
  );
  // nights a guest elsewhere takes are drawn as their stay, not as closed nights on top of it
  const blocks = await rawRows<Omit<GridBlock, "site"> & { site: string | null }>(
    tx,
    sql`select u.property_id as "propertyId", u.room_type_id as "roomTypeId", u.date_from::text as "from", u.date_to::text as "to",
        u.reason, l.name as site
      from unit_block u left join calendar_link l on l.id = u.calendar_link_id
      where u.property_id in (${ids}) and u.cancelled_at is null
        and u.date_to > ${q.dateFrom} and u.date_from <= ${q.dateTo}
        and not exists (select 1 from calendar_link_entry e where e.block_id = u.id and e.kind = 'stay' and e.gone_at is null)
      order by u.date_from`,
  );
  return {
    stays,
    blocks: [
      ...blocks.map(({ site, ...b }) => (site === null ? b : { ...b, site })),
      ...(await takenWithOthers(tx, q)),
    ],
  };
}

/**
 * Combined listings (spec 06 §6.7b): nights that are full because the whole house is booked, or
 * one of its floors. The listing itself has nothing on them, so the calendar says who has.
 * Only where one stay is enough to fill it; a night with rooms left needs no explaining.
 */
async function takenWithOthers(
  tx: Tx,
  q: { dateFrom: string; dateTo: string; propertyIds: readonly string[] },
): Promise<GridBlock[]> {
  const ids = sql.join(
    q.propertyIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const nights = await rawRows<Required<GridBlock>>(
    tx,
    sql`select t.property_id as "propertyId", t.id as "roomTypeId", x.a::text as "from", x.b::text as "to", 'combined' as reason,
        case when s.property_id = t.property_id then s.title
          when (select count(*) from room_type k where k.property_id = s.property_id and k.archived_at is null) > 1
            then sp.title || ', ' || s.title
          else sp.title end as site
      from ${TIED_LISTINGS} d
        join room_type t on t.id = d.target and t.property_id in (${ids}) and t.archived_at is null
        join room_type s on s.id = d.source and s.archived_at is null
        join property sp on sp.id = s.property_id
        join lateral (
          select br.checkin_date as a, br.checkout_date as b from booking bk join booking_room br on br.booking_id = bk.id
            where bk.property_id = s.property_id and bk.status <> 'cancelled' and br.room_type_id = s.id
              and br.checkout_date > ${q.dateFrom}::date and br.checkin_date <= ${q.dateTo}::date
          union
          select u.date_from, u.date_to from unit_block u
            where u.property_id = s.property_id and u.room_type_id = s.id and u.cancelled_at is null and u.reduces_availability
              and u.date_to > ${q.dateFrom}::date and u.date_from <= ${q.dateTo}::date
        ) x on true
      order by x.a, x.b, t.id, s.id`,
  );
  // stays that follow each other in the same house read as one closed stretch
  const stretches: Array<Required<GridBlock>> = [];
  for (const n of nights) {
    const last = stretches.findLast((s) => s.roomTypeId === n.roomTypeId && s.site === n.site);
    if (last && n.from <= last.to) last.to = n.to > last.to ? n.to : last.to;
    else stretches.push({ ...n });
  }
  return stretches;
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
    updated_at: string;
  }>(
    tx,
    sql`select rate_plan_id as id, date::text, sync_state as state, version, values as value, greatest(updated_at, coalesce(synced_at, updated_at)) as updated_at
      from rate_day where property_id in (${ids}) and greatest(updated_at, coalesce(synced_at, updated_at)) > ${since} order by 6 limit 5000`,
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
      from availability_day where property_id in (${ids}) and greatest(updated_at, coalesce(synced_at, updated_at)) > ${since} order by 6 limit 5000`,
  );
  return [
    ...rate.map((r) => ({
      kind: "rate" as const,
      id: r.id,
      date: r.date,
      state: r.state,
      version: r.version,
      value: r.value,
      updatedAt: r.updated_at,
    })),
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

/** Room-type capacity change: availability follows for future dates (spec 06 §6.2, availability is derived). */
export async function applyCountChange(
  tx: Tx,
  roomTypeId: string,
  delta: number,
  from: string,
): Promise<number> {
  const res =
    await tx.execute(sql`update availability_day set available = greatest(0, available + ${delta}), sync_state = 'pending', version = version + 1, updated_at = now()
    where room_type_id = ${roomTypeId} and date >= ${from}`);
  return Number((res as { rowCount?: number }).rowCount ?? 0);
}
