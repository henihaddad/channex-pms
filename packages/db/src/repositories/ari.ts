import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  AUTOMATED_RATE_SOURCES,
  stated,
  type AriCellStore,
  type CellOutcome,
  type CellRef,
  type DesiredAri,
  type KeptWhy,
  type NightOnOffer,
  type NightTaken,
  type PendingAri,
  type RateCell,
  type RestrictionValues,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { DrizzlePriceHistoryRepository } from "./price-history.js";

/**
 * Cells a push picks up. `in_flight` is included: the per-property lease keeps two pushes
 * apart, so a cell still in flight when a push starts was left behind by a job that died.
 */
const PENDING_STATES = ["pending", "failed", "conflicted", "in_flight"] as const;

type RateRef = Extract<CellRef, { kind: "rate" }>;
type AvailRef = Extract<CellRef, { kind: "availability" }>;
type RateOutcome = Extract<CellOutcome, { kind: "rate" }>;
type AvailOutcome = Extract<CellOutcome, { kind: "availability" }>;

const CHUNK = 1000;
function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}
/** Postgres array literals for unnest(), built from bound values so every driver accepts them. */
const list = (v: Array<string | number>) =>
  sql`array[${sql.join(
    v.map((x) => sql`${x}`),
    sql`, `,
  )}]`;
const ids = (v: string[]) => list(v);
const dates = (v: Array<{ date: string }>) => list(v.map((c) => c.date));
const versions = (v: Array<{ version: number }>) => list(v.map((c) => c.version));
const reasons = (v: CellOutcome[]) =>
  list(v.map((c) => (c.status === "failed" && c.reason !== "retry" ? c.reason : "")));

/**
 * Who set the price stays who set it, when only a stay rule of the night changes (spec 11 OPP-2).
 * Smart pricing leaves a price by hand alone for as long as it is held, and reads that off the last
 * write (YR-5): one that nobody holds any more would look fresh again, so it stops being by hand.
 */
const PRICE_BY = sql`case when rate_day.source not in (${sql.join(
  AUTOMATED_RATE_SOURCES.map((x) => sql`${x}`),
  sql`, `,
)}) and exists (select 1 from smart_pricing p where p.rate_plan_id = rate_day.rate_plan_id and p.enabled_at is not null
    and (rate_day.updated_at <= p.enabled_at or rate_day.updated_at <= now() - make_interval(hours => p.hold_hours)))
  then excluded.source else rate_day.source end`;

/** A night of a room type as the host sees it: free rooms, and how many the rules keep back. */
export interface RoomsLeft {
  roomTypeId: string;
  date: string;
  available: number;
  kept: number;
  why: KeptWhy | null;
}

/** Nights, the last one included, on which every price plan of a room type is stopped. */
export async function stoppedNights(
  tx: Tx,
  roomTypeId: string,
  q: { from: string; to: string },
): Promise<Set<string>> {
  const rows = await rawRows<{ date: string }>(
    tx,
    sql`select date::text from rate_day
        where rate_plan_id in (select id from rate_plan where room_type_id = ${roomTypeId} and archived_at is null)
          and date between ${q.from} and ${q.to}
        group by date having bool_and(coalesce((values->>'stopSell')::boolean, false))`,
  );
  return new Set(rows.map((r) => r.date));
}

/** A counted night; `taken` is what other listings of the same rooms took of it (spec 06 §6.2a). */
export type CountedNight = NightOnOffer & { taken?: number };

/**
 * ARI cell store over availability_day / rate_day (spec 05 §5.4.5). Versions
 * make "edited during flight" safe: an outcome applies only when the version
 * it was computed for is still current.
 */
export class DrizzleAriStore implements AriCellStore {
  constructor(private readonly tx: Tx) {}

  /** Local edit path (CAL-3): desired changes, version bumps, state returns to pending. */
  async setRate(
    propertyId: string,
    orgId: string,
    ratePlanId: string,
    date: string,
    values: RestrictionValues,
    source = "manual",
    updatedBy?: string,
  ): Promise<void> {
    await this.tx.execute(sql`
      insert into rate_day (org_id, property_id, rate_plan_id, date, values, sync_state, source, version, updated_by, updated_at)
      values (${orgId}, ${propertyId}, ${ratePlanId}, ${date}, ${JSON.stringify(values)}::jsonb, 'pending', ${source}, 1, ${updatedBy ?? null}, now())
      on conflict (rate_plan_id, date) do update set
        values = rate_day.values || excluded.values, sync_state = 'pending', source = excluded.source, attempts = 0,
        version = rate_day.version + 1, updated_by = excluded.updated_by, updated_at = now(), last_error = null`);
  }

  /**
   * Many nights in one statement per thousand: a year of prices is one round trip, not 365.
   * Two edits of the same night in one call are merged first, the later one winning. With
   * `keepsPrice` they are about stay rules only, and whoever set the price stays its author; a cell
   * that names its `source` belongs to that one again.
   */
  async setRates(
    propertyId: string,
    orgId: string,
    cells: readonly RateCell[],
    source = "manual",
    updatedBy?: string,
    opts: { keepsPrice?: boolean } = {},
  ): Promise<void> {
    const merged = new Map<string, RateCell>();
    for (const c of cells) {
      const key = `${c.ratePlanId}|${c.date}`;
      const had = merged.get(key);
      merged.set(key, had ? { ...c, values: { ...had.values, ...c.values } } : c);
    }
    for (const part of chunks([...merged.values()]))
      await this.tx.execute(sql`
        insert into rate_day (org_id, property_id, rate_plan_id, date, values, sync_state, source, version, updated_by, updated_at)
        select ${orgId}, ${propertyId}, x."ratePlanId", x.date, x.values, 'pending', coalesce(x.source, ${source}), 1, ${updatedBy ?? null}, now()
        from jsonb_to_recordset(${JSON.stringify(part)}::jsonb) as x("ratePlanId" uuid, date date, values jsonb, source text)
        on conflict (rate_plan_id, date) do update set
          values = rate_day.values || excluded.values, sync_state = 'pending', source = ${opts.keepsPrice ? PRICE_BY : sql`excluded.source`}, attempts = 0,
          version = rate_day.version + 1, updated_by = excluded.updated_by, updated_at = now(), last_error = null`);
  }

  /**
   * What these nights say now, keyed `plan|date`, and held until the transaction ends: whoever writes
   * them next waits, so what is written down as changed is what has changed (CAL-8).
   */
  async lockRates(
    ratePlanIds: readonly string[],
    nights: readonly string[],
  ): Promise<Map<string, RestrictionValues>> {
    if (ratePlanIds.length === 0 || nights.length === 0) return new Map();
    const rows = await rawRows<{ plan: string; date: string; values: RestrictionValues }>(
      this.tx,
      sql`select rate_plan_id as plan, date::text, values from rate_day
          where rate_plan_id = any(${uuids(ratePlanIds)})
            and date in (select value::date from jsonb_array_elements_text(${JSON.stringify(nights)}::jsonb))
          order by rate_plan_id, date for update`,
    );
    return new Map(rows.map((r) => [`${r.plan}|${r.date}`, r.values]));
  }

  /**
   * The nights of a listing as they were where it came from (spec 05 §5.3a). `same` ones are not
   * sent: the channel manager has them already. What somebody typed here meanwhile stays.
   */
  async takeOver(propertyId: string, orgId: string, nights: readonly NightTaken[]): Promise<void> {
    for (const part of chunks([...nights]))
      await this.tx.execute(sql`
        insert into rate_day (org_id, property_id, rate_plan_id, date, values, synced_values, synced_at, sync_state, source, version, updated_at)
        select ${orgId}, ${propertyId}, x."ratePlanId", x.date, x.values, case when x.same then x.values end, case when x.same then now() end,
          case when x.same then 'synced' else 'pending' end, case when x.shut then 'taken_over_shut' else 'taken_over' end, 1, now()
        from jsonb_to_recordset(${JSON.stringify(part)}::jsonb) as x("ratePlanId" uuid, date date, values jsonb, same boolean, shut boolean)
        on conflict (rate_plan_id, date) do update set
          values = excluded.values || rate_day.values, sync_state = 'pending', attempts = 0,
          version = rate_day.version + 1, updated_at = now(), last_error = null`);
  }

  /**
   * A night that came to us closed, and now a guest has its last room: it had been full, not closed.
   * It is on sale again should they cancel. Says how many nights that were.
   */
  async wereFull(
    propertyId: string,
    nights: ReadonlyArray<{ roomTypeId: string | null; date: string }>,
  ): Promise<number> {
    if (nights.length === 0) return 0;
    const opened = await rawRows<{ orgId: string; ratePlanId: string; date: string }>(
      this.tx,
      sql`update rate_day rd set values = rd.values || '{"stopSell": false}'::jsonb, source = 'taken_over',
            sync_state = 'pending', attempts = 0, version = rd.version + 1, updated_at = now(), last_error = null
          from rate_plan rp, availability_day ad, jsonb_to_recordset(${JSON.stringify(nights)}::jsonb) as n("roomTypeId" uuid, date date)
          where rd.property_id = ${propertyId} and rd.source = 'taken_over_shut' and rd.date = n.date
            and rp.id = rd.rate_plan_id and rp.room_type_id = n."roomTypeId"
            and ad.room_type_id = n."roomTypeId" and ad.date = n.date and ad.available = 0
          returning rd.org_id as "orgId", rd.rate_plan_id as "ratePlanId", rd.date::text as date`,
    );
    if (opened.length > 0)
      await new DrizzlePriceHistoryRepository(this.tx, opened[0]!.orgId).record(
        { propertyId, source: "taken_over", changedBy: null },
        opened.map((o) => ({ ...o, change: { stopSell: [true, false] } })),
      );
    return opened.length;
  }

  /**
   * The counted nights of one room type (INV-2, spec 06 §6.4). Nights somebody asked to count are
   * always written and sent again. With `onlyChanged`, for the nights around them and the listings
   * of the same rooms, a night that comes out as it was is left alone, and one whose number for the
   * channels stays the same is stored without being sent. Says how many nights were written.
   */
  async setNights(
    propertyId: string,
    orgId: string,
    roomTypeId: string,
    nights: readonly CountedNight[],
    updatedBy: string,
    opts: { onlyChanged?: boolean } = {},
  ): Promise<number> {
    const columns = sql`date date, available int, kept int, why text, "keptDirect" int, taken int, "overbookedBy" int`;
    let written = 0;
    for (const part of chunks(nights.map((n) => ({ taken: 0, ...n })))) {
      const rows = sql`jsonb_to_recordset(${JSON.stringify(part)}::jsonb) as x(${columns})`;
      if (!opts.onlyChanged) {
        await this.tx.execute(sql`
          insert into availability_day (org_id, property_id, room_type_id, date, available, kept, kept_why, kept_direct, taken, overbooked, sync_state, version, updated_by, updated_at)
          select ${orgId}, ${propertyId}, ${roomTypeId}, x.date, x.available, x.kept, x.why, x."keptDirect", x.taken, x."overbookedBy", 'pending', 1, ${updatedBy}, now()
          from ${rows}
          on conflict (room_type_id, date) do update set
            available = excluded.available, kept = excluded.kept, kept_why = excluded.kept_why, kept_direct = excluded.kept_direct,
            taken = excluded.taken, overbooked = excluded.overbooked,
            sync_state = 'pending', attempts = 0, version = availability_day.version + 1,
            updated_by = excluded.updated_by, updated_at = now(), last_error = null`);
        written += part.length;
        continue;
      }
      const changed = await rawRows<{ n: number }>(
        this.tx,
        sql`with written as (
          update availability_day a set
            available = x.available, kept = x.kept, kept_why = x.why, kept_direct = x."keptDirect", taken = x.taken, overbooked = x."overbookedBy",
            sync_state = case when x.sent = a.open_channels then a.sync_state else 'pending' end,
            last_error = case when x.sent = a.open_channels then a.last_error end,
            attempts = case when x.sent = a.open_channels then a.attempts else 0 end,
            version = a.version + (x.sent <> a.open_channels)::int,
            updated_by = ${updatedBy}, updated_at = now()
          from (select x.*, greatest(x.available - x.kept - x."keptDirect", 0) as sent from ${rows}) x
          where a.room_type_id = ${roomTypeId} and a.date = x.date
            and (a.available, a.kept, a.kept_why, a.kept_direct, a.taken, a.overbooked) is distinct from (x.available, x.kept, x.why, x."keptDirect", x.taken, x."overbookedBy")
          returning 1) select count(*)::int as n from written`,
      );
      written += changed[0]!.n;
    }
    return written;
  }

  /**
   * Rooms nobody is in, night by night: what the host can still sell, whatever the booking rules
   * keep from guests. The channels and the booking site read what is open to them instead.
   */
  async roomsLeft(propertyId: string, dateFrom: string, dateTo: string): Promise<RoomsLeft[]> {
    return rawRows<RoomsLeft>(
      this.tx,
      sql`select room_type_id as "roomTypeId", date::text as date, available, kept, kept_why as why
          from availability_day where property_id = ${propertyId} and date between ${dateFrom} and ${dateTo}`,
    );
  }

  async settlePast(propertyId: string, today: string): Promise<number> {
    const open = sql.join(
      PENDING_STATES.map((state) => sql`${state}`),
      sql`, `,
    );
    let settled = 0;
    for (const table of [s.rateDay, s.availabilityDay]) {
      const rows = await rawRows<{ n: number }>(
        this.tx,
        sql`with settled as (
              update ${table} set sync_state = 'past', last_error = null
              where property_id = ${propertyId} and sync_state in (${open}) and date < ${today}
              returning 1)
            select count(*)::int as n from settled`,
      );
      settled += rows[0]?.n ?? 0;
    }
    return settled;
  }

  async loadPending(propertyId: string): Promise<PendingAri> {
    const rate = await this.tx
      .select({
        ratePlanId: s.rateDay.ratePlanId,
        date: s.rateDay.date,
        values: s.rateDay.values,
        version: s.rateDay.version,
        lastError: s.rateDay.lastError,
      })
      .from(s.rateDay)
      .where(
        and(
          eq(s.rateDay.propertyId, propertyId),
          inArray(s.rateDay.syncState, [...PENDING_STATES]),
        ),
      );
    const availability = await this.tx
      .select({
        roomTypeId: s.availabilityDay.roomTypeId,
        date: s.availabilityDay.date,
        available: s.availabilityDay.openChannels,
        version: s.availabilityDay.version,
        lastError: s.availabilityDay.lastError,
      })
      .from(s.availabilityDay)
      .where(
        and(
          eq(s.availabilityDay.propertyId, propertyId),
          inArray(s.availabilityDay.syncState, [...PENDING_STATES]),
        ),
      );
    return {
      rate: rate
        .filter((r) => r.lastError !== "validation")
        .map((r) => ({
          ratePlanId: r.ratePlanId,
          date: r.date,
          // a night whose first maximum was undone may still hold a null, which the channel refuses
          values: stated(r.values),
          version: r.version,
        })),
      availability: availability
        .filter((r) => r.lastError !== "validation")
        .map((r) => ({
          roomTypeId: r.roomTypeId,
          date: r.date,
          availability: r.available ?? 0,
          version: r.version,
        })),
    };
  }

  async markInFlight(
    _propertyId: string,
    cells: Array<CellRef & { version: number }>,
  ): Promise<void> {
    const rate = cells.filter((c): c is RateRef & { version: number } => c.kind === "rate");
    const avail = cells.filter(
      (c): c is AvailRef & { version: number } => c.kind === "availability",
    );
    for (const chunk of chunks(rate))
      await this.tx.execute(sql`
        update rate_day r set sync_state = 'in_flight', attempts = r.attempts + 1
        from unnest(${ids(chunk.map((c) => c.ratePlanId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(rate_plan_id, date, version)
        where r.rate_plan_id = v.rate_plan_id and r.date = v.date and r.version = v.version`);
    for (const chunk of chunks(avail))
      await this.tx.execute(sql`
        update availability_day a set sync_state = 'in_flight', attempts = a.attempts + 1
        from unnest(${ids(chunk.map((c) => c.roomTypeId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(room_type_id, date, version)
        where a.room_type_id = v.room_type_id and a.date = v.date and a.version = v.version`);
  }

  /**
   * Outcomes are applied in one statement per (kind, outcome) group: a push touches
   * thousands of cells and the worker sits far from the database, so per-cell
   * statements took minutes and jobs died mid-way, leaving cells in flight.
   */
  async applyOutcomes(_propertyId: string, outcomes: CellOutcome[]): Promise<void> {
    const rate = outcomes.filter((o): o is RateOutcome => o.kind === "rate");
    const avail = outcomes.filter((o): o is AvailOutcome => o.kind === "availability");
    const bucket = <T extends CellOutcome>(list: T[]) => ({
      synced: list.filter((o) => o.status === "synced"),
      retry: list.filter((o) => o.status !== "synced" && o.reason === "retry"),
      failed: list.filter((o) => o.status !== "synced" && o.reason !== "retry"),
    });
    const r = bucket(rate);
    const a = bucket(avail);
    for (const chunk of chunks(r.synced))
      await this.tx.execute(sql`
        update rate_day r set sync_state = 'synced', synced_values = r.values, synced_at = now(), last_error = null
        from unnest(${ids(chunk.map((c) => c.ratePlanId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(rate_plan_id, date, version)
        where r.rate_plan_id = v.rate_plan_id and r.date = v.date and r.version = v.version`);
    for (const chunk of chunks(r.retry))
      await this.tx.execute(sql`
        update rate_day r set sync_state = 'pending', last_error = null
        from unnest(${ids(chunk.map((c) => c.ratePlanId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(rate_plan_id, date, version)
        where r.rate_plan_id = v.rate_plan_id and r.date = v.date and r.version = v.version`);
    for (const chunk of chunks(r.failed))
      await this.tx.execute(sql`
        update rate_day r set sync_state = 'failed', last_error = 'validation',
          synced_values = coalesce(r.synced_values, '{}'::jsonb) || jsonb_build_object('_reason', v.reason)
        from unnest(${ids(chunk.map((c) => c.ratePlanId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[], ${reasons(chunk)}::text[]) as v(rate_plan_id, date, version, reason)
        where r.rate_plan_id = v.rate_plan_id and r.date = v.date and r.version = v.version`);
    for (const chunk of chunks(a.synced))
      await this.tx.execute(sql`
        update availability_day a set sync_state = 'synced', synced_available = a.open_channels, synced_at = now(), last_error = null
        from unnest(${ids(chunk.map((c) => c.roomTypeId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(room_type_id, date, version)
        where a.room_type_id = v.room_type_id and a.date = v.date and a.version = v.version`);
    for (const chunk of chunks(a.retry))
      await this.tx.execute(sql`
        update availability_day a set sync_state = 'pending', last_error = null
        from unnest(${ids(chunk.map((c) => c.roomTypeId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(room_type_id, date, version)
        where a.room_type_id = v.room_type_id and a.date = v.date and a.version = v.version`);
    for (const chunk of chunks(a.failed))
      await this.tx.execute(sql`
        update availability_day a set sync_state = 'failed', last_error = 'validation'
        from unnest(${ids(chunk.map((c) => c.roomTypeId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(room_type_id, date, version)
        where a.room_type_id = v.room_type_id and a.date = v.date and a.version = v.version`);
  }

  async markConflicted(
    _propertyId: string,
    cells: Array<CellRef & { version: number }>,
  ): Promise<void> {
    const rate = cells.filter((c): c is RateRef & { version: number } => c.kind === "rate");
    const avail = cells.filter(
      (c): c is AvailRef & { version: number } => c.kind === "availability",
    );
    for (const chunk of chunks(rate))
      await this.tx.execute(sql`
        update rate_day r set sync_state = 'conflicted'
        from unnest(${ids(chunk.map((c) => c.ratePlanId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(rate_plan_id, date, version)
        where r.rate_plan_id = v.rate_plan_id and r.date = v.date and r.version = v.version and r.sync_state = 'synced'`);
    for (const chunk of chunks(avail))
      await this.tx.execute(sql`
        update availability_day a set sync_state = 'conflicted'
        from unnest(${ids(chunk.map((c) => c.roomTypeId))}::uuid[], ${dates(chunk)}::date[], ${versions(chunk)}::int[]) as v(room_type_id, date, version)
        where a.room_type_id = v.room_type_id and a.date = v.date and a.version = v.version and a.sync_state = 'synced'`);
  }

  loadDesired(propertyId: string, dateFrom: string, dateTo: string): Promise<DesiredAri> {
    return this.nights(sql`property_id = ${propertyId} and date between ${dateFrom} and ${dateTo}`);
  }

  /** What the channels had taken from us before that moment, and nobody has changed here since. */
  loadTaken(
    propertyId: string,
    dateFrom: string,
    dateTo: string,
    before: string,
  ): Promise<DesiredAri> {
    return this.nights(sql`property_id = ${propertyId} and date between ${dateFrom} and ${dateTo}
      and sync_state = 'synced' and synced_at < ${before}::timestamptz`);
  }

  private async nights(which: SQL): Promise<DesiredAri> {
    const rate = await rawRows<DesiredAri["rate"][number]>(
      this.tx,
      sql`select rate_plan_id as "ratePlanId", date::text as date, values, version, sync_state as state
          from rate_day where ${which}`,
    );
    return {
      rate: rate.map((r) => ({ ...r, values: stated(r.values) })),
      availability: await rawRows<DesiredAri["availability"][number]>(
        this.tx,
        sql`select room_type_id as "roomTypeId", date::text as date, open_channels as availability, version, sync_state as state
            from availability_day where ${which}`,
      ),
    };
  }

  /** Sync Health numbers (CX-8). */
  async health(propertyId: string): Promise<Record<string, number>> {
    const rows = await rawRows<{ sync_state: string; n: number }>(
      this.tx,
      sql`
      select sync_state, count(*)::int as n from (
        select sync_state from rate_day where property_id = ${propertyId}
        union all select sync_state from availability_day where property_id = ${propertyId}) x group by sync_state`,
    );
    return Object.fromEntries(rows.map((r) => [r.sync_state, r.n]));
  }
}
