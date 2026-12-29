import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  Id,
  LocalDate,
  OTA_CHANNELS,
  usualCommissionBps,
  type DailyFact,
  type Snapshot,
  type ChannelRow,
  type AlertCandidate,
  type AlertParams,
  type AlertType,
  type NearNight,
} from "@pms/core";
import * as s from "../schema/index.js";
import { CANCELLED_AT, dayThere } from "../moments.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { BOOKED_AT } from "./booked-at.js";
import { letters } from "./channel-name.js";
import { roomsPerNight, WHOLES } from "./inventory.js";
import { askNews } from "./outbox.js";

const num = (v: unknown): number => Number(v ?? 0);

/** The alerts of one listing, or of all of them. */
const ofProperty = (propertyId?: string): SQL =>
  propertyId ? sql`and property_id = ${propertyId}` : sql``;

/** OTA names normalised in SQL exactly as `providerCode` does in core, so facts and screens agree. */
const CHANNEL_SQL = sql`case
  when b.ota_name is null or lower(b.ota_name) in ('', 'direct', 'staff', 'manual', 'website', 'phone', 'walk-in', 'walk_in') then 'direct'
  when lower(b.ota_name) like '%booking%' then 'booking_com'
  when lower(b.ota_name) like '%airbnb%' then 'airbnb'
  when lower(b.ota_name) like '%vrbo%' or lower(b.ota_name) like '%homeaway%' then 'vrbo'
  when lower(b.ota_name) like '%expedia%' or lower(b.ota_name) like '%hotels.com%' then 'expedia'
  else regexp_replace(lower(b.ota_name), '[^a-z0-9]+', '_', 'g') end`;

/** What the channel usually keeps, in basis points, for a booking that does not say. */
const USUAL_COMMISSION_SQL = sql`(case ${CHANNEL_SQL} ${sql.join(
  OTA_CHANNELS.map((c) => sql.raw(`when '${c}' then ${String(usualCommissionBps(c))}`)),
  sql` `,
)} else 0 end)`;

/** Nobody should have to open the alerts page to learn of these: they are told the moment they are raised. */
const TOLD_WHEN_RAISED: ReadonlySet<AlertType> = new Set([
  "double_booking",
  "booked_while_closed",
  "booking_not_taken",
  "calendar_unreadable",
]);

export interface DailyFactRow extends DailyFact {
  propertyId: string;
  currency: string;
}

export interface PropertyLeagueRow {
  propertyId: string;
  title: string;
  currency: string;
  facts: DailyFact[];
  budgetRoomRevenueMinor: number | null;
  budgetOccupancyBps: number | null;
}

export interface AlertRow {
  id: string;
  propertyId: string | null;
  type: string;
  key: string;
  severity: string;
  title: string;
  detail: string;
  link: string;
  /** What the sentence is made of; null on alerts from before it was kept. */
  params: AlertParams | null;
  state: string;
  raisedOn: string;
  createdAt: string;
}

/** What was still being saved while the figures were worked out is looked at once more. */
const OVERLAP = sql`interval '2 minutes'`;

/**
 * The places of every organization whose figures are older than what they are made of (spec 11
 * §11.5): a stay came, changed, moved or went, nobody showed up, something was charged, rooms were
 * closed, opened or added, there or at a listing that sells the same rooms. With them come those
 * that have no figures yet, those the night left out because the worker was not running, and those
 * that were archived and still have days ahead. `day` is one that has begun, or is about to, at
 * every place.
 */
export async function placesBehind(
  tx: Tx,
  day: string,
  orgId?: string,
): Promise<Array<{ orgId: string; propertyId: string }>> {
  const since = sql`(now() - interval '26 hours')`;
  return rawRows<{ orgId: string; propertyId: string }>(
    tx,
    sql`with recursive changed as (
          select property_id, updated_at as at from booking where updated_at > ${since}
          union all
          -- and wherever the guest was before (spec 08 §8.4b)
          select rt.property_id, b.updated_at from booking b join stay_move m on m.booking_id = b.id join room_type rt on rt.id in (m.from_room_type_id, m.to_room_type_id)
          where b.updated_at > ${since}
          union all
          select b.property_id, ss.updated_at from stay_state ss join booking b on b.id = ss.booking_id where ss.updated_at > ${since}
          union all
          select fo.property_id, fl.created_at from folio_line fl join folio fo on fo.id = fl.folio_id where fl.created_at > ${since}
          union all
          select property_id, updated_at from unit_block where updated_at > ${since}
          union all
          select property_id, updated_at from room_type where updated_at > ${since}),
        -- a night sold at one listing takes the room of the others that sell it (spec 06 §6.2a)
        shared(one, other) as (
          select w.property_id, p.property_id from room_type_part x join room_type w on w.id = x.whole_id join room_type p on p.id = x.part_id
          where w.property_id <> p.property_id),
        reached(property_id, at) as (
          select property_id, max(at) from changed group by 1
          union
          select case when x.one = r.property_id then x.other else x.one end, r.at from reached r join shared x on r.property_id in (x.one, x.other)),
        latest as (select property_id, max(at) as at from reached group by 1)
        select p.org_id as "orgId", p.id as "propertyId" from property p
        left join agg_daily_kpi k on k.property_id = p.id and k.date = ${day}
        left join latest l on l.property_id = p.id
        where ${orgId ? sql`p.org_id = ${orgId} and` : sql``} case when p.archived_at is null
          then k.computed_at is null or k.computed_at < ${since} or l.at > k.computed_at - ${OVERLAP}
          else k.computed_at is not null end
        order by 1, 2`,
  );
}

/** Rollups, KPI reads, snapshots, alerts, budgets and report schedules (spec 11 §11.5). */
export class DrizzleAnalyticsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- rollups ---------------------------------------------------------------------------------

  /**
   * Recompute facts and the daily aggregate over [from, to], for every property of the org or for
   * some of them. Idempotent: rows in the range are replaced from operational tables, so a
   * cancellation restates its original stay date (spec 11 §11.5). A place's figures begin on the day
   * it was added or with its first stay, whichever came first: before that it was no empty home. What
   * it earned before it was archived stays. Two runs for the same organization follow one another:
   * the second would otherwise meet rows of the first that it has not seen.
   */
  async rebuild(
    from: string,
    to: string,
    propertyIds?: readonly string[] | null,
  ): Promise<{ nights: number; bookings: number; days: number }> {
    const only = (property: SQL): SQL =>
      propertyIds ? sql`and ${property} = any(${uuids(propertyIds)})` : sql``;
    await this.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`rollups:${this.orgId}`}, 0))`,
    );
    // a guest who was moved here takes the nights along, so they go as well where they were
    const nightsHere = propertyIds
      ? sql`and (property_id = any(${uuids(propertyIds)}) or (booking_id, date) in (
          select br.booking_id, d.date from booking_room_day d join booking_room br on br.id = d.booking_room_id
          where d.property_id = any(${uuids(propertyIds)}) and d.date between ${from} and ${to}))`
      : sql``;
    await this.tx.execute(
      sql`delete from fact_room_night where org_id = ${this.orgId} and date >= ${from} and date <= ${to} ${nightsHere}`,
    );
    const nights = await this.tx.execute(sql`
      insert into fact_room_night (org_id, property_id, booking_id, date, room_type_id, rooms, channel, status, room_revenue_minor, commission_minor, commission_estimated, withheld_tax_minor, lead_days, is_direct, currency)
      with ${WHOLES}
      -- the property the night was slept in: a guest may have been moved since
      select b.org_id, min(d.property_id::text)::uuid, b.id, d.date, min(d.room_type_id::text)::uuid, sum(coalesce(w.rooms, 1))::int as rooms,
             ${CHANNEL_SQL} as channel,
             case when b.status = 'cancelled' or bool_and(d.status = 'cancelled') then 'cancelled'
                  when exists (select 1 from stay_state ss where ss.booking_id = b.id and ss.state = 'no_show') then 'no_show'
                  else 'confirmed' end as status,
             sum(d.amount_minor) as room_revenue_minor,
             case when b.total_amount_minor > 0 then round(sum(d.amount_minor) * coalesce(b.ota_commission_minor, est.minor, 0)::numeric / greatest(b.total_amount_minor, 1)) else 0 end as commission_minor,
             (b.ota_commission_minor is null and est.minor > 0) as commission_estimated,
             case when wt.minor > 0 then coalesce(round(sum(d.amount_minor) * wt.minor / nullif((
               select sum(all_nights.amount_minor) from booking_room wr join booking_room_day all_nights on all_nights.booking_room_id = wr.id where wr.booking_id = b.id), 0)), 0) else 0 end as withheld_tax_minor,
             (b.arrival_date - ${dayThere(BOOKED_AT)}) as lead_days,
             (${CHANNEL_SQL}) = 'direct' as is_direct,
             b.currency
      from booking b
      join property p on p.id = b.property_id
      join booking_room br on br.booking_id = b.id
      join booking_room_day d on d.booking_room_id = br.id
      left join whole w on w.id = d.room_type_id
      left join lateral (select round(b.total_amount_minor * ${USUAL_COMMISSION_SQL} / 10000.0) as minor) est on true
      left join lateral (select coalesce(sum((t->>'amount')::numeric), 0) as minor from booking_revision r, jsonb_array_elements(coalesce(r.normalised->'taxes', '[]'::jsonb)) t
        where r.booking_id = b.id and r.channex_revision_id = b.last_revision_id::text and (t->>'withheldByOta')::boolean and (t->>'isInclusive')::boolean) wt on true
      where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and d.date >= ${from} and d.date <= ${to} ${only(sql`d.property_id`)}
      group by b.id, p.timezone, d.date, est.minor, wt.minor`);
    await this.tx.execute(
      sql`delete from fact_booking where org_id = ${this.orgId} and booking_id in (select id from booking where org_id = ${this.orgId} and departure_date > ${from} and arrival_date <= ${to} ${only(sql`property_id`)})`,
    );
    const bookings = await this.tx.execute(sql`
      insert into fact_booking (org_id, property_id, booking_id, channel, booked_date, arrival_date, departure_date, nights, status, total_minor, room_revenue_minor, commission_minor, lead_days, cancelled_date, currency)
      select b.org_id, b.property_id, b.id, ${CHANNEL_SQL},
             ${dayThere(BOOKED_AT)} as booked_date,
             b.arrival_date, b.departure_date, (b.departure_date - b.arrival_date),
             case when b.status = 'cancelled' then 'cancelled' when exists (select 1 from stay_state ss where ss.booking_id = b.id and ss.state = 'no_show') then 'no_show' else 'confirmed' end,
             b.total_amount_minor,
             coalesce((select sum(d.amount_minor) from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = b.id and d.status = 'confirmed'), 0),
             coalesce(b.ota_commission_minor, 0),
             (b.arrival_date - ${dayThere(BOOKED_AT)}),
             case when b.status = 'cancelled' then ${dayThere(CANCELLED_AT)} else null end,
             b.currency
      from booking b join property p on p.id = b.property_id
      where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.departure_date > ${from} and b.arrival_date <= ${to} ${only(sql`b.property_id`)}`);
    await this.tx.execute(
      sql`delete from agg_daily_kpi where org_id = ${this.orgId} and date >= ${from} and date <= ${to} ${only(sql`property_id`)}`,
    );
    // one pass over each table, then a join per property and day: 200 places × 400 days stay quick
    const days = await this.tx.execute(sql`
      insert into agg_daily_kpi (org_id, property_id, date, rooms_available, rooms_sold, room_revenue_minor, total_revenue_minor, commission_minor, withheld_tax_minor, bookings_created, cancellations, arrivals, no_shows, direct_nights, currency, computed_at)
      with ${roomsPerNight({
        where: sql`p.org_id = ${this.orgId} and (p.archived_at is null or p.archived_at >= ${from}::date) ${only(sql`p.id`)}`,
        from,
        to,
        closed: "repairs",
      })},
        begins as (
          select p.id, least(${dayThere(sql`p.created_at`)},
            (select min(b.arrival_date) from booking b where b.property_id = p.id and b.mapping_state = 'mapped' and b.status <> 'cancelled'),
            (select min(f.date) from fact_room_night f where f.property_id = p.id and f.status <> 'cancelled')) as day
          from property p join asked on asked.id = p.id),
        sold as (
          select property_id, date, sum(rooms) as n, sum(room_revenue_minor) as revenue, sum(commission_minor) as commission,
            sum(withheld_tax_minor) as withheld, sum(rooms) filter (where is_direct) as direct
          from fact_room_night where org_id = ${this.orgId} and date >= ${from} and date <= ${to} and status = 'confirmed' ${only(sql`property_id`)} group by 1, 2),
        extra as (
          select fo.property_id, fl.date, sum(fl.amount_minor) as minor from folio_line fl join folio fo on fo.id = fl.folio_id
          where fo.org_id = ${this.orgId} and fl.date >= ${from} and fl.date <= ${to} and fl.kind not in ('room', 'room_revenue', 'payment', 'deposit') ${only(sql`fo.property_id`)} group by 1, 2),
        booked as (
          select property_id, booked_date as date, count(*) as n from fact_booking
          where org_id = ${this.orgId} and booked_date >= ${from} and booked_date <= ${to} ${only(sql`property_id`)} group by 1, 2),
        gone as (
          select property_id, cancelled_date as date, count(*) as n from fact_booking
          where org_id = ${this.orgId} and cancelled_date >= ${from} and cancelled_date <= ${to} ${only(sql`property_id`)} group by 1, 2),
        came as (
          select property_id, arrival_date as date, count(*) filter (where status <> 'cancelled') as n, count(*) filter (where status = 'no_show') as absent
          from fact_booking where org_id = ${this.orgId} and arrival_date >= ${from} and arrival_date <= ${to} ${only(sql`property_id`)} group by 1, 2)
      select p.org_id, p.id, d.date, d.available,
             coalesce(sold.n, 0), coalesce(sold.revenue, 0), coalesce(sold.revenue, 0) + coalesce(extra.minor, 0),
             coalesce(sold.commission, 0), coalesce(sold.withheld, 0),
             coalesce(booked.n, 0), coalesce(gone.n, 0), coalesce(came.n, 0), coalesce(came.absent, 0),
             coalesce(sold.direct, 0), p.currency, now()
      from rooms d join property p on p.id = d.property_id join begins on begins.id = p.id and d.date >= begins.day
      left join sold on sold.property_id = p.id and sold.date = d.date
      left join extra on extra.property_id = p.id and extra.date = d.date
      left join booked on booked.property_id = p.id and booked.date = d.date
      left join gone on gone.property_id = p.id and gone.date = d.date
      left join came on came.property_id = p.id and came.date = d.date
      where p.archived_at is null or d.date < ${dayThere(sql`p.archived_at`)}`);
    const count = (r: unknown) =>
      num((r as { rowCount?: number }).rowCount ?? (Array.isArray(r) ? r.length : 0));
    return { nights: count(nights), bookings: count(bookings), days: count(days) };
  }

  /**
   * The first night of the oldest stay that the figures do not have as it is now: it came along with
   * a new channel, somebody changed it long after it was over, or the figures begin after it. `null`
   * when there is none.
   */
  async oldestToRestate(
    today: string,
    since: string,
    propertyIds?: readonly string[] | null,
  ): Promise<string | null> {
    const [r] = await rawRows<{ day: string | null }>(
      this.tx,
      sql`select min(b.arrival_date)::text as day from booking b
          left join fact_booking f on f.booking_id = b.id
          left join agg_daily_kpi k on k.property_id = b.property_id and k.date = ${today}
          where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.arrival_date >= ${since}
            ${propertyIds ? sql`and b.property_id = any(${uuids(propertyIds)})` : sql``}
            and (f.booking_id is null or b.updated_at > k.computed_at - ${OVERLAP}
              or (b.status <> 'cancelled' and b.arrival_date < (select min(first.date) from agg_daily_kpi first where first.property_id = b.property_id)))`,
    );
    return r?.day ?? null;
  }

  // ---- reads --------------------------------------------------------------------------------------

  async daily(f: {
    from: string;
    to: string;
    propertyIds?: string[] | null;
  }): Promise<DailyFactRow[]> {
    const rows = await rawRows<{
      property_id: string;
      date: string;
      rooms_available: number;
      rooms_sold: number;
      room_revenue_minor: number;
      total_revenue_minor: number;
      commission_minor: number;
      withheld_tax_minor: number;
      bookings_created: number;
      cancellations: number;
      arrivals: number;
      no_shows: number;
      direct_nights: number;
      currency: string;
    }>(
      this.tx,
      sql`select property_id, date::text, rooms_available, rooms_sold, room_revenue_minor, total_revenue_minor, commission_minor, withheld_tax_minor, bookings_created, cancellations, arrivals, no_shows, direct_nights, currency
          from agg_daily_kpi where org_id = ${this.orgId} and date >= ${f.from} and date < ${f.to} ${f.propertyIds ? sql`and property_id = any(${uuids(f.propertyIds)})` : sql``} order by property_id, date`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      date: r.date,
      roomsAvailable: num(r.rooms_available),
      roomsSold: num(r.rooms_sold),
      roomRevenueMinor: num(r.room_revenue_minor),
      totalRevenueMinor: num(r.total_revenue_minor),
      commissionMinor: num(r.commission_minor),
      withheldTaxMinor: num(r.withheld_tax_minor),
      bookingsCreated: num(r.bookings_created),
      cancellations: num(r.cancellations),
      arrivals: num(r.arrivals),
      noShows: num(r.no_shows),
      directNights: num(r.direct_nights),
      currency: r.currency,
    }));
  }

  /** The same numbers straight from the SQL aggregate, for the equivalence test (spec 11 §11.6). */
  async occupancyFromSql(
    from: string,
    to: string,
    propertyId: string | null,
  ): Promise<number | null> {
    const [r] = await rawRows<{ bps: number | null }>(
      this.tx,
      sql`select case when sum(rooms_available) > 0 then round(sum(rooms_sold)::numeric * 10000 / sum(rooms_available)) else null end as bps
          from agg_daily_kpi where org_id = ${this.orgId} and date >= ${from} and date < ${to} ${propertyId ? sql`and property_id = ${propertyId}` : sql``}`,
    );
    return r?.bps === null || r?.bps === undefined ? null : num(r.bps);
  }

  async league(from: string, to: string): Promise<PropertyLeagueRow[]> {
    const props = await rawRows<{ id: string; title: string; currency: string }>(
      this.tx,
      sql`select id, title, currency from property where org_id = ${this.orgId} and archived_at is null order by title`,
    );
    const facts = await this.daily({ from, to });
    const budgets = await rawRows<{ property_id: string; revenue: number; occ: number | null }>(
      this.tx,
      sql`select property_id, sum(room_revenue_minor) as revenue, avg(occupancy_bps)::int as occ from budget where org_id = ${this.orgId} and month >= date_trunc('month', ${from}::date) and month < ${to}::date group by property_id`,
    );
    return props.map((p) => {
      const b = budgets.find((x) => x.property_id === p.id);
      return {
        propertyId: p.id,
        title: p.title,
        currency: p.currency,
        facts: facts.filter((f) => f.propertyId === p.id),
        budgetRoomRevenueMinor: b ? num(b.revenue) : null,
        budgetOccupancyBps: b?.occ ?? null,
      };
    });
  }

  async channels(from: string, to: string, propertyIds?: string[] | null): Promise<ChannelRow[]> {
    const rows = await rawRows<{
      channel: string;
      nights: number;
      revenue: number;
      commission: number;
      estimated: boolean;
    }>(
      this.tx,
      sql`select channel, sum(rooms)::int as nights, sum(room_revenue_minor) as revenue, sum(commission_minor) as commission, bool_or(commission_estimated) as estimated
          from fact_room_night where org_id = ${this.orgId} and status = 'confirmed' and date >= ${from} and date < ${to} ${propertyIds ? sql`and property_id = any(${uuids(propertyIds)})` : sql``} group by channel order by nights desc`,
    );
    return rows.map((r) => ({
      channel: r.channel,
      nights: num(r.nights),
      revenueMinor: num(r.revenue),
      commissionMinor: num(r.commission),
      commissionEstimated: r.estimated,
    }));
  }

  async leadTimes(
    from: string,
    to: string,
    propertyIds?: string[] | null,
  ): Promise<Array<{ channel: string; leadDays: number }>> {
    const rows = await rawRows<{ channel: string; lead_days: number }>(
      this.tx,
      sql`select channel, lead_days from fact_booking where org_id = ${this.orgId} and booked_date >= ${from} and booked_date < ${to} and status <> 'cancelled' ${propertyIds ? sql`and property_id = any(${uuids(propertyIds)})` : sql``}`,
    );
    return rows.map((r) => ({ channel: r.channel, leadDays: num(r.lead_days) }));
  }

  async bookingsCount(
    from: string,
    to: string,
    propertyIds?: string[] | null,
  ): Promise<{ bookings: number; nights: number }> {
    const [r] = await rawRows<{ bookings: number; nights: number }>(
      this.tx,
      sql`select count(*)::int as bookings, coalesce(sum(nights), 0)::int as nights from fact_booking where org_id = ${this.orgId} and status = 'confirmed' and arrival_date >= ${from} and arrival_date < ${to} ${propertyIds ? sql`and property_id = any(${uuids(propertyIds)})` : sql``}`,
    );
    return { bookings: num(r?.bookings), nights: num(r?.nights) };
  }

  // ---- snapshots (pace, pickup) --------------------------------------------------------------

  /** SnapshotSource for the nightly job: rooms available and sold per stay date from live inventory and bookings. */
  async onTheBooks(
    propertyId: string,
    from: LocalDate,
    days: number,
  ): Promise<
    Array<{
      stayDate: LocalDate;
      roomsAvailable: number;
      roomsSold: number;
      roomRevenueMinor: number;
      currency: string;
    }>
  > {
    const to = from.plusDays(days).toString();
    const rows = await rawRows<{
      date: string;
      available: number;
      sold: number;
      revenue: number;
      currency: string;
    }>(
      this.tx,
      sql`with ${roomsPerNight({ where: sql`p.id = ${propertyId}`, from: from.toString(), to: from.plusDays(days - 1).toString(), closed: "repairs" })},
          sold as (select d.date, sum(coalesce(w.rooms, 1)) as rooms, sum(d.amount_minor) as revenue
            from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id left join whole w on w.id = d.room_type_id
            where b.property_id = ${propertyId} and b.status <> 'cancelled' and d.status = 'confirmed' and d.date >= ${from.toString()} and d.date < ${to} group by 1)
          select r.date::text as date, r.available, coalesce(s.rooms, 0)::int as sold, coalesce(s.revenue, 0) as revenue,
             (select currency from property where id = ${propertyId}) as currency
          from rooms r left join sold s using (date) order by r.date`,
    );
    return rows.map((r) => ({
      stayDate: LocalDate.parse(r.date),
      roomsAvailable: num(r.available),
      roomsSold: num(r.sold),
      roomRevenueMinor: num(r.revenue),
      currency: r.currency,
    }));
  }

  async snapshots(f: {
    propertyIds?: string[] | null;
    stayFrom: string;
    stayTo: string;
    snapshotFrom: string;
    snapshotTo: string;
  }): Promise<Snapshot[]> {
    const rows = await rawRows<{
      stay_date: string;
      snapshot_date: string;
      sold: number;
      revenue: number;
    }>(
      this.tx,
      sql`select stay_date::text, snapshot_date::text, sum(rooms_sold)::int as sold, sum(room_revenue_minor) as revenue from otb_snapshot
          where org_id = ${this.orgId} and stay_date >= ${f.stayFrom} and stay_date < ${f.stayTo} and snapshot_date >= ${f.snapshotFrom} and snapshot_date <= ${f.snapshotTo}
          ${f.propertyIds ? sql`and property_id = any(${uuids(f.propertyIds)})` : sql``} group by stay_date, snapshot_date`,
    );
    return rows.map((r) => ({
      stayDate: r.stay_date,
      snapshotDate: r.snapshot_date,
      roomsSold: num(r.sold),
      roomRevenueMinor: num(r.revenue),
    }));
  }

  async snapshotMonths(): Promise<number> {
    const [r] = await rawRows<{ months: number | null }>(
      this.tx,
      sql`select (extract(year from age(max(snapshot_date), min(snapshot_date))) * 12 + extract(month from age(max(snapshot_date), min(snapshot_date))))::int as months from otb_snapshot where org_id = ${this.orgId}`,
    );
    return num(r?.months);
  }

  // ---- alert inputs (spec 11 §11.4) -----------------------------------------------------------------

  /** The nights from today on, with what is sold of them and what a guest could still book. */
  async nearDates(
    today: string,
    days: number,
  ): Promise<Array<NearNight & { propertyId: string; propertyTitle: string; rooms: number }>> {
    return rawRows(
      this.tx,
      sql`with ${WHOLES}
          select k.property_id as "propertyId", p.title as "propertyTitle", k.date::text,
            (select coalesce(sum(rt.count_of_rooms), 0) from room_type rt
              where rt.property_id = p.id and rt.archived_at is null and rt.id not in (select id from whole))::int as rooms,
            case when k.rooms_available > 0 then round(k.rooms_sold::numeric * 10000 / k.rooms_available)::int end as "occupancyBps",
            (k.date - ${today}::date)::int as "daysOut",
            coalesce((select sum(greatest(a.open_channels, a.open_direct)) from availability_day a
              where a.property_id = p.id and a.date = k.date), greatest(k.rooms_available - k.rooms_sold, 0))::int as left
          from agg_daily_kpi k join property p on p.id = k.property_id where k.org_id = ${this.orgId} and k.date >= ${today} and k.date < ${today}::date + ${days}::int and p.state = 'live'`,
    );
  }

  /**
   * How long each connected channel has brought nothing, and how often it did before: `usualDays` is
   * the average between two of its bookings over the year before the last one, by the moment the
   * channel took them. Not the booking site: it has no connection that could break unnoticed.
   */
  async channelSilence(): Promise<
    Array<{
      connectionId: string;
      propertyId: string;
      propertyTitle: string;
      channel: string;
      activeSince: string;
      lastBookingAt: string | null;
      bookings: number;
      usualDays: number | null;
    }>
  > {
    return rawRows(
      this.tx,
      sql`with made as materialized (
            select b.property_id, ${letters(sql`b.ota_name`)} as ota,
              ${BOOKED_AT} as at
            from booking b where b.org_id = ${this.orgId} and b.created_at > now() - interval '3 years'),
          connections as (
            select c.id, c.property_id, p.title, c.adapter_code, ${letters(sql`c.adapter_code`)} as ota, c.created_at
            from channel_connection c join property p on p.id = c.property_id
            where c.org_id = ${this.orgId} and c.state = 'active' and c.archived_at is null and c.adapter_code <> 'direct'),
          brought as (
            select c.id, m.at, max(m.at) over (partition by c.id) as last from connections c
            join made m on m.property_id = c.property_id and m.ota like '%' || c.ota || '%')
          select c.id as "connectionId", c.property_id as "propertyId", c.title as "propertyTitle", c.adapter_code as channel,
            c.created_at::text as "activeSince", max(b.last)::text as "lastBookingAt", count(b.at)::int as bookings,
            (extract(epoch from (max(b.at) - min(b.at))) / 86400 / nullif(count(b.at) - 1, 0))::float8 as "usualDays"
          from connections c left join brought b on b.id = c.id and b.at > b.last - interval '365 days'
          group by c.id, c.property_id, c.title, c.adapter_code, c.created_at order by c.id`,
    );
  }

  async cancellationRates(today: string): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      channel: string;
      recentRateBps: number | null;
      baselineRateBps: number | null;
      recentBookings: number;
      recentCancelled: number;
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      title: string;
      channel: string;
      recent_bookings: number;
      recent_cancelled: number;
      base_bookings: number;
      base_cancelled: number;
    }>(
      this.tx,
      sql`select fb.property_id, p.title, fb.channel,
             count(*) filter (where fb.booked_date >= ${today}::date - 30)::int as recent_bookings,
             count(*) filter (where fb.booked_date >= ${today}::date - 30 and fb.status = 'cancelled')::int as recent_cancelled,
             count(*) filter (where fb.booked_date < ${today}::date - 30 and fb.booked_date >= ${today}::date - 395)::int as base_bookings,
             count(*) filter (where fb.booked_date < ${today}::date - 30 and fb.booked_date >= ${today}::date - 395 and fb.status = 'cancelled')::int as base_cancelled
          from fact_booking fb join property p on p.id = fb.property_id where fb.org_id = ${this.orgId} group by fb.property_id, p.title, fb.channel`,
    );
    const bps = (n: number, d: number) => (d > 0 ? Math.round((n * 10_000) / d) : null);
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.title,
      channel: r.channel,
      recentRateBps: bps(num(r.recent_cancelled), num(r.recent_bookings)),
      baselineRateBps: bps(num(r.base_cancelled), num(r.base_bookings)),
      recentBookings: num(r.recent_bookings),
      recentCancelled: num(r.recent_cancelled),
    }));
  }

  /** Nights still to come that a channel refused, that read back different, or that have waited for half an hour. */
  async syncHealthByProperty(): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      failed: number;
      conflicted: number;
      pending: number;
    }>
  > {
    const cells = (table: SQL) => sql`(
      select count(*) filter (where c.sync_state = 'failed') as failed,
             count(*) filter (where c.sync_state = 'conflicted') as conflicted,
             count(*) filter (where c.sync_state in ('pending', 'in_flight') and c.updated_at < now() - interval '30 minutes') as pending
      from ${table} c where c.property_id = p.id and c.sync_state in ('failed', 'conflicted', 'pending', 'in_flight')
        and c.date >= (now() at time zone p.timezone)::date)`;
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", p.title as "propertyTitle", (r.failed + a.failed)::int as failed,
            (r.conflicted + a.conflicted)::int as conflicted, (r.pending + a.pending)::int as pending
          from property p cross join lateral ${cells(sql`rate_day`)} r cross join lateral ${cells(sql`availability_day`)} a
          where p.org_id = ${this.orgId} and p.state = 'live' and p.archived_at is null`,
    );
  }

  async unacked(): Promise<{ count: number; oldestMinutes: number }> {
    const [r] = await rawRows<{ n: number; oldest: number | null }>(
      this.tx,
      sql`select count(*)::int as n, coalesce(extract(epoch from (now() - min(received_at))) / 60, 0)::int as oldest from booking_revision where org_id = ${this.orgId} and acked_at is null`,
    );
    return { count: num(r?.n), oldestMinutes: num(r?.oldest) };
  }

  async reviewAverages(today: string): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      recentAvg: number | null;
      baselineAvg: number | null;
      recentReviews: number;
      baselineReviews: number;
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      title: string;
      recent: number | null;
      baseline: number | null;
      recent_n: number;
      baseline_n: number;
    }>(
      this.tx,
      sql`select r.property_id, p.title, avg(r.rating) filter (where r.inserted_at >= ${today}::date - 30) as recent, avg(r.rating) filter (where r.inserted_at < ${today}::date - 30) as baseline,
            count(r.rating) filter (where r.inserted_at >= ${today}::date - 30) as recent_n, count(r.rating) filter (where r.inserted_at < ${today}::date - 30) as baseline_n
          from review r join property p on p.id = r.property_id where r.org_id = ${this.orgId} group by r.property_id, p.title`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.title,
      recentAvg: r.recent === null ? null : Number(r.recent),
      baselineAvg: r.baseline === null ? null : Number(r.baseline),
      recentReviews: num(r.recent_n),
      baselineReviews: num(r.baseline_n),
    }));
  }

  /**
   * Statement-to-report reconciliation input (spec 11 §11.3): billed nights net of later restatements
   * against the report's confirmed revenue, over the days that the agreement covered. Statements for
   * periods from `since` on. Where the two differ, `follows` says that the next statement carries all
   * of the difference.
   */
  async statementReconciliation(since: string): Promise<
    Array<{
      statementId: string;
      propertyId: string;
      propertyTitle: string;
      period: string;
      currency: string;
      statementMinor: number;
      reportMinor: number;
      follows: boolean;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      title: string;
      currency: string;
      period_from: string;
      billed: number;
      restated: number;
      report: number;
    }>(
      this.tx,
      sql`select st.id, st.property_id, p.title, st.currency, st.period_from::text,
             coalesce((select sum(l.amount_minor) from owner_statement_line l where l.statement_id = st.id and l.kind = 'booking_revenue'), 0) as billed,
             coalesce((select sum(l.amount_minor) from owner_statement_line l join owner_statement st2 on st2.id = l.statement_id where st2.agreement_key = st.agreement_key and st2.state <> 'void' and l.kind = 'adjustment' and l.basis->>'originStatementId' = st.id::text), 0) as restated,
             coalesce((select sum(f.room_revenue_minor) from jsonb_array_elements(st.segments) seg join fact_room_night f
               on f.property_id = st.property_id and f.status = 'confirmed' and f.date >= (seg->>'from')::date and f.date < (seg->>'to')::date), 0) as report
          from owner_statement st join property p on p.id = st.property_id
          join owner_agreement a on a.agreement_key = st.agreement_key and a.version = 1
          where st.org_id = ${this.orgId} and st.state in ('sent', 'paid') and a.unit_ids is null and st.period_from >= ${since}`,
    );
    const differ = rows.filter((r) => num(r.billed) + num(r.restated) !== num(r.report));
    const next = differ.length ? await this.nextStatements(differ.map((r) => r.id)) : [];
    return rows.map((r) => ({
      statementId: r.id,
      propertyId: r.property_id,
      propertyTitle: r.title,
      period: r.period_from.slice(0, 7),
      currency: r.currency,
      statementMinor: num(r.billed) + num(r.restated),
      reportMinor: num(r.report),
      follows: next.some(
        (n) => n.id === r.id && n.more && num(r.billed) + num(n.restated) === num(r.report),
      ),
    }));
  }

  /**
   * What will have been put right on a statement when the next one of its agreement has gone out, and
   * whether one will come. The rule is the one of `restatementAdjustments`: every night that was billed
   * is put right once, and a draft is written anew until somebody approves it.
   */
  private nextStatements(
    ids: readonly string[],
  ): Promise<Array<{ id: string; restated: number; more: boolean }>> {
    return rawRows(
      this.tx,
      sql`select st.id, coalesce(sum(coalesce(done.amount_minor, today.amount_minor - n.amount_minor)), 0) as restated,
             exists (select 1 from owner_agreement v where v.agreement_key = st.agreement_key and (v.effective_to is null or v.effective_to > st.period_to)) as more
          from owner_statement st
          left join owner_statement_night n on n.statement_id = st.id
          left join lateral (
            select coalesce(sum(d.amount_minor), 0) as amount_minor from booking b
              join booking_room br on br.booking_id = b.id
              join booking_room_day d on d.booking_room_id = br.id and d.date = n.date and d.status = 'confirmed' and d.property_id = st.property_id
            where b.id = n.booking_id and b.status <> 'cancelled') today on true
          left join lateral (
            select l.amount_minor from owner_statement_line l join owner_statement later on later.id = l.statement_id
            where later.agreement_key = st.agreement_key and later.state not in ('draft', 'void')
              and l.adjustment_id = concat_ws(':', 'restate', st.id, n.room_key, n.date) limit 1) done on true
          where st.org_id = ${this.orgId} and st.id = any(${uuids(ids)})
          group by st.id`,
    );
  }

  // ---- alerts -------------------------------------------------------------------------------------------

  async raise(candidates: readonly AlertCandidate[], today: string): Promise<number> {
    let raised = 0;
    // nights a channel refused and rooms booked twice are told; the other conditions wait on the
    // alerts page
    let news = candidates.some((c) => c.type === "sync_degraded" && c.severity === "critical");
    for (const c of candidates) {
      const said = {
        severity: c.severity,
        title: c.title,
        detail: c.detail,
        link: c.link,
        params: c.params ?? null,
      };
      const [open] = await rawRows<{ id: string }>(
        this.tx,
        sql`select id from alert where org_id = ${this.orgId} and type = ${c.type} and key = ${c.key} and state in ('open', 'acknowledged') limit 1`,
      );
      if (open) {
        // ALRT-1: one live alert per condition. Its words follow the facts: the empty nights of
        // Monday are not the empty nights of Thursday
        await this.tx.update(s.alert).set(said).where(eq(s.alert.id, open.id));
        continue;
      }
      const rows = await this.tx
        .insert(s.alert)
        .values({
          id: Id.next(),
          orgId: this.orgId,
          propertyId: c.propertyId,
          type: c.type,
          key: c.key,
          ...said,
          raisedOn: today,
        })
        .onConflictDoUpdate({
          target: [s.alert.orgId, s.alert.type, s.alert.key, s.alert.raisedOn],
          set: { ...said, state: "open", resolvedAt: null },
          setWhere: sql`${s.alert.state} = 'resolved' and ${s.alert.acknowledgedBy} is null`,
        })
        .returning({ id: s.alert.id });
      raised += rows.length;
      news ||= rows.length > 0 && TOLD_WHEN_RAISED.has(c.type);
    }
    if (news) await askNews(this.tx, this.orgId);
    return raised;
  }

  /** The alerts of these types that are not over, by key: whether somebody has looked at one yet. */
  async standing(
    types: readonly AlertType[],
    propertyId?: string,
  ): Promise<Map<string, { id: string; seen: boolean; params: AlertParams | null }>> {
    const rows = await rawRows<{
      id: string;
      key: string;
      seen: boolean;
      params: AlertParams | null;
    }>(
      this.tx,
      sql`select id, key, state = 'acknowledged' as seen, params from alert where org_id = ${this.orgId} and state in ('open', 'acknowledged')
        ${ofProperty(propertyId)}
        and type in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`,
    );
    return new Map(rows.map((r) => [r.key, { id: r.id, seen: r.seen, params: r.params }]));
  }

  /** Whether any alert of these types still waits for somebody, seen or not. */
  async hasLiveAlert(types: readonly AlertType[]): Promise<boolean> {
    const [r] = await rawRows<{ live: boolean }>(
      this.tx,
      sql`select exists (select 1 from alert where org_id = ${this.orgId} and state in ('open', 'acknowledged')
        and type in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})) as live`,
    );
    return r!.live;
  }

  async alerts(state: string | null = null, limit = 100): Promise<AlertRow[]> {
    const rows = await rawRows<{
      id: string;
      property_id: string | null;
      type: string;
      key: string;
      severity: string;
      title: string;
      detail: string;
      link: string;
      params: AlertParams | null;
      state: string;
      raised_on: string;
      created_at: string;
    }>(
      this.tx,
      sql`select id, property_id, type, key, severity, title, detail, link, params, state, raised_on::text, created_at::text from alert where org_id = ${this.orgId} ${state ? sql`and state = ${state}` : sql``} order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end, created_at desc limit ${limit}`,
    );
    return rows.map((r) => ({
      id: r.id,
      propertyId: r.property_id,
      type: r.type,
      key: r.key,
      severity: r.severity,
      title: r.title,
      detail: r.detail,
      link: r.link,
      params: r.params,
      state: r.state,
      raisedOn: r.raised_on,
      createdAt: r.created_at,
    }));
  }

  async setAlertState(
    id: string,
    state: "acknowledged" | "actioned" | "resolved",
    userId: string,
  ): Promise<void> {
    await this.tx.execute(
      sql`update alert set state = ${state}, acknowledged_by = coalesce(acknowledged_by, ${userId}), acknowledged_at = coalesce(acknowledged_at, now()), resolved_at = case when ${state !== "acknowledged"} then now() else resolved_at end where id = ${id} and org_id = ${this.orgId}`,
    );
  }

  /** Auto-resolve open alerts whose condition no longer holds. */
  async resolveStale(
    type: AlertType,
    liveKeys: readonly string[],
    propertyId?: string,
  ): Promise<number> {
    const r = await this.tx.execute(
      sql`update alert set state = 'resolved', resolved_at = now() where org_id = ${this.orgId} ${ofProperty(propertyId)} and type = ${type} and state in ('open', 'acknowledged') and not (key = any(${sql`array[${sql.join(
        [...liveKeys, "__none__"].map((k) => sql`${k}::text`),
        sql`, `,
      )}]`}))`,
    );
    return num((r as { rowCount?: number }).rowCount);
  }

  /** Listings that came with a calendar that stopped, and where nobody has opened a later night yet. */
  async calendarsStillEnded(): Promise<string[]> {
    const rows = await rawRows<{ key: string }>(
      this.tx,
      sql`select a.key from alert a join property p on p.id = a.property_id
          where a.org_id = ${this.orgId} and a.type = 'calendar_ended' and a.state in ('open', 'acknowledged') and p.archived_at is null
            and not exists (select 1 from rate_day rd where rd.property_id = p.id and rd.date > coalesce((a.params->>'last')::date, ${dayThere(sql`a.created_at`)} - 1)
              and rd.values ? 'rate' and not coalesce((rd.values->>'stopSell')::boolean, false))`,
    );
    return rows.map((r) => r.key);
  }

  async alertStats(days = 90): Promise<Array<{ type: string; raised: number; actioned: number }>> {
    const rows = await rawRows<{ type: string; raised: number; actioned: number }>(
      this.tx,
      sql`select type, count(*)::int as raised, count(*) filter (where state = 'actioned')::int as actioned from alert where org_id = ${this.orgId} and created_at > now() - (${days}::text || ' days')::interval group by type`,
    );
    return rows.map((r) => ({ type: r.type, raised: num(r.raised), actioned: num(r.actioned) }));
  }

  // ---- budgets and schedules ------------------------------------------------------------------------

  async upsertBudget(b: {
    propertyId: string;
    month: string;
    roomRevenueMinor: number;
    occupancyBps: number | null;
    createdBy: string;
  }): Promise<void> {
    await this.tx
      .insert(s.budget)
      .values({ id: Id.next(), orgId: this.orgId, ...b })
      .onConflictDoUpdate({
        target: [s.budget.propertyId, s.budget.month],
        set: { roomRevenueMinor: b.roomRevenueMinor, occupancyBps: b.occupancyBps },
      });
  }

  async schedules(): Promise<Array<typeof s.reportSchedule.$inferSelect>> {
    return this.tx
      .select()
      .from(s.reportSchedule)
      .where(eq(s.reportSchedule.orgId, this.orgId))
      .orderBy(s.reportSchedule.createdAt);
  }

  async saveSchedule(x: {
    reportKey: string;
    name: string;
    filters: Record<string, unknown>;
    recipients: string[];
    cadence: "daily" | "weekly" | "monthly";
    format: "csv" | "pdf";
    createdBy: string;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.reportSchedule).values({ id, orgId: this.orgId, ...x });
    return id;
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.tx
      .delete(s.reportSchedule)
      .where(and(eq(s.reportSchedule.id, id), eq(s.reportSchedule.orgId, this.orgId)));
  }

  async markScheduleSent(id: string): Promise<void> {
    await this.tx
      .update(s.reportSchedule)
      .set({ lastSentAt: sql`now()` })
      .where(eq(s.reportSchedule.id, id));
  }
}
