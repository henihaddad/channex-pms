import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  Id,
  LocalDate,
  type DailyFact,
  type Snapshot,
  type ChannelRow,
  type AlertCandidate,
  type AlertFacts,
  type NearNight,
} from "@pms/core";
import * as s from "../schema/index.js";
import { CANCELLED_AT, dayThere, MADE_AT } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";

const num = (v: unknown): number => Number(v ?? 0);

interface BookingPointer {
  bookingId: string;
  propertyTitle: string;
  channel: string | null;
  arrivalDate: string;
  nights: number;
}

/** The details Today writes under its numbers and in its "Needs you" rows. */
export interface TodayDetails {
  /** Whether the organization has ever had a booking: until then Today is the first-run checklist. */
  anyBooking: boolean;
  arrivalsFormsDone: number;
  sameDayChangeovers: number;
  revenueSameDayLastWeekMinor: number;
  /** When a channel last accepted a push from us (the newest synced night). */
  lastSyncAt: string | null;
  /** When the longest-waiting guest message past its target arrived. */
  oldestBreachingSince: string | null;
  /** The portfolio's city when every property is in one. */
  city: string | null;
  unmapped: BookingPointer | null;
  unassigned: BookingPointer | null;
  changeoverNoCleaner: {
    count: number;
    first: { propertyTitle: string; from: string; to: string } | null;
  };
  failedPayouts: {
    count: number;
    first: {
      ownerName: string;
      amountMinor: number;
      currency: string;
      reason: string | null;
    } | null;
  };
  statementsToReview: {
    count: number;
    first: {
      statementId: string;
      ownerName: string;
      netDueMinor: number | null;
      currency: string;
      periodFrom: string;
    } | null;
  };
  arrivals: Array<{
    bookingId: string;
    formDone: boolean;
    arrivalTime: string | null;
    codeSent: boolean;
    adults: number;
  }>;
}
const uuids = (ids: readonly string[]) =>
  ids.length === 0
    ? sql`array[]::uuid[]`
    : sql`array[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]`;

/** OTA names normalised in SQL exactly as `providerCode` does in core, so facts and screens agree. */
const CHANNEL_SQL = sql`case
  when b.ota_name is null or lower(b.ota_name) in ('', 'direct', 'staff', 'manual', 'website', 'phone', 'walk-in', 'walk_in') then 'direct'
  when lower(b.ota_name) like '%booking%' then 'booking_com'
  when lower(b.ota_name) like '%airbnb%' then 'airbnb'
  when lower(b.ota_name) like '%expedia%' or lower(b.ota_name) like '%hotels.com%' or lower(b.ota_name) like '%vrbo%' then 'expedia'
  else regexp_replace(lower(b.ota_name), '[^a-z0-9]+', '_', 'g') end`;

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
  /** Plain English; a page words `facts` in the reader's language when there are any. */
  title: string;
  detail: string;
  link: string;
  facts: AlertFacts | null;
  state: string;
  raisedOn: string;
  createdAt: string;
}

/** What was still being saved while the figures were worked out is looked at once more. */
const OVERLAP = sql`interval '2 minutes'`;

/**
 * Listings of every organization whose figures are older than what they are made of (spec 11 §11.5):
 * a stay came, changed or went, nobody showed up, something was charged, rooms were closed or added.
 * With them come those that have no figures yet, those the night left out because the worker was not
 * running, and those that were archived and still have days ahead. `day` is a day that has begun or
 * is about to at every listing.
 */
export async function listingsBehind(
  tx: Tx,
  day: string,
  orgId?: string,
): Promise<Array<{ orgId: string; propertyId: string }>> {
  const since = sql`(now() - interval '26 hours')`;
  return rawRows<{ orgId: string; propertyId: string }>(
    tx,
    sql`with changed as (
          select property_id, updated_at as at from booking where updated_at > ${since}
          union all
          select b.property_id, ss.updated_at from stay_state ss join booking b on b.id = ss.booking_id where ss.updated_at > ${since}
          union all
          select fo.property_id, fl.created_at from folio_line fl join folio fo on fo.id = fl.folio_id where fl.created_at > ${since}
          union all
          select property_id, greatest(created_at, cancelled_at) from unit_block where created_at > ${since} or cancelled_at > ${since}
          union all
          select property_id, updated_at from room_type where updated_at > ${since}),
        latest as (select property_id, max(at) as at from changed group by 1)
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
   * cancellation restates its original stay date (spec 11 §11.5). Each source is added up once per
   * property and day, so that a listing with years of stays costs no more than its rows. A listing's
   * figures begin on the day it was added or with its first stay, whichever came first: before that it
   * was no empty home. What it earned before it was archived stays. Two runs for the same organization
   * follow one another: the second would otherwise meet rows of the first that it has not seen.
   */
  async rebuild(
    from: string,
    to: string,
    propertyIds?: readonly string[] | null,
  ): Promise<{ nights: number; bookings: number; days: number }> {
    const homes = sql`(select id from property where org_id = ${this.orgId}
      ${propertyIds ? sql`and id = any(${uuids(propertyIds)})` : sql``})`;
    const stays = propertyIds ? sql`and b.property_id in ${homes}` : sql``;
    await this.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`rollups:${this.orgId}`}, 0))`,
    );
    await this.tx.execute(
      sql`delete from fact_room_night where org_id = ${this.orgId} and date >= ${from} and date <= ${to}
        ${propertyIds ? sql`and property_id in ${homes}` : sql``}`,
    );
    const nights = await this.tx.execute(sql`
      insert into fact_room_night (org_id, property_id, booking_id, date, room_type_id, channel, status, room_revenue_minor, commission_minor, commission_estimated, withheld_tax_minor, lead_days, is_direct, currency)
      select b.org_id, b.property_id, b.id, d.date, min(d.room_type_id::text)::uuid,
             ${CHANNEL_SQL} as channel,
             case when b.status = 'cancelled' or bool_and(d.status = 'cancelled') then 'cancelled'
                  when b.id in (select ss.booking_id from stay_state ss where ss.org_id = ${this.orgId} and ss.state = 'no_show') then 'no_show'
                  else 'confirmed' end as status,
             sum(d.amount_minor) as room_revenue_minor,
             case when b.total_amount_minor > 0 then round(sum(d.amount_minor) * coalesce(b.ota_commission_minor, est.minor, 0)::numeric / greatest(b.total_amount_minor, 1)) else 0 end as commission_minor,
             (b.ota_commission_minor is null and est.minor > 0) as commission_estimated,
             case when wt.minor > 0 then coalesce(round(sum(d.amount_minor) * wt.minor / nullif((
               select sum(w.amount_minor) from booking_room wr join booking_room_day w on w.booking_room_id = wr.id where wr.booking_id = b.id), 0)), 0) else 0 end as withheld_tax_minor,
             (b.arrival_date - ${dayThere(MADE_AT)}) as lead_days,
             (${CHANNEL_SQL}) = 'direct' as is_direct,
             b.currency
      from booking b
      join property p on p.id = b.property_id
      join booking_room br on br.booking_id = b.id
      join booking_room_day d on d.booking_room_id = br.id
      left join lateral (select case ${CHANNEL_SQL} when 'booking_com' then round(b.total_amount_minor * 0.15) when 'airbnb' then round(b.total_amount_minor * 0.03) when 'expedia' then round(b.total_amount_minor * 0.18) else 0 end as minor) est on true
      left join lateral (select coalesce(sum(round((t->>'amount')::numeric)), 0) as minor from booking_revision r, jsonb_array_elements(coalesce(r.normalised->'taxes', '[]'::jsonb)) t
        where r.channex_revision_id = b.last_revision_id::text and (t->>'withheldByOta')::boolean and (t->>'isInclusive')::boolean) wt on true
      where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and d.date >= ${from} and d.date <= ${to} ${stays}
      group by b.id, d.date, p.timezone, est.minor, wt.minor`);
    await this.tx.execute(
      sql`delete from fact_booking where org_id = ${this.orgId} and booking_id in (select b.id from booking b where b.org_id = ${this.orgId} and b.departure_date > ${from} and b.arrival_date <= ${to} ${stays})`,
    );
    const bookings = await this.tx.execute(sql`
      insert into fact_booking (org_id, property_id, booking_id, channel, booked_date, arrival_date, departure_date, nights, status, total_minor, room_revenue_minor, commission_minor, lead_days, cancelled_date, currency)
      select b.org_id, b.property_id, b.id, ${CHANNEL_SQL},
             ${dayThere(MADE_AT)} as booked_date,
             b.arrival_date, b.departure_date, (b.departure_date - b.arrival_date),
             case when b.status = 'cancelled' then 'cancelled'
                  when b.id in (select ss.booking_id from stay_state ss where ss.org_id = ${this.orgId} and ss.state = 'no_show') then 'no_show'
                  else 'confirmed' end,
             b.total_amount_minor,
             coalesce((select sum(d.amount_minor) from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = b.id and d.status = 'confirmed'), 0),
             coalesce(b.ota_commission_minor, 0),
             (b.arrival_date - ${dayThere(MADE_AT)}),
             case when b.status = 'cancelled' then ${dayThere(CANCELLED_AT)} else null end,
             b.currency
      from booking b join property p on p.id = b.property_id where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.departure_date > ${from} and b.arrival_date <= ${to} ${stays}`);
    await this.tx.execute(
      sql`delete from agg_daily_kpi where org_id = ${this.orgId} and date >= ${from} and date <= ${to}
        ${propertyIds ? sql`and property_id in ${homes}` : sql``}`,
    );
    const days = await this.tx.execute(sql`
      with days as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date),
      begins as (
        select p.id, least(${dayThere(sql`p.created_at`)}, (select min(b.arrival_date) from booking b where b.property_id = p.id and b.mapping_state = 'mapped')) as day
        from property p where p.id in ${homes}),
      rooms as (select property_id, sum(count_of_rooms) as n from room_type where property_id in ${homes} group by 1),
      closed as (
        select ub.property_id, d.date, count(*) as n from unit_block ub join days d on ub.date_from <= d.date and ub.date_to > d.date
        where ub.property_id in ${homes} and ub.cancelled_at is null and ub.reduces_availability and ub.reason in ('maintenance', 'renovation')
        group by 1, 2),
      nights as (
        select property_id, date, count(*) as sold, count(*) filter (where is_direct) as direct,
               sum(room_revenue_minor) as revenue, sum(commission_minor) as commission, sum(withheld_tax_minor) as withheld
        from fact_room_night where property_id in ${homes} and date >= ${from} and date <= ${to} and status = 'confirmed'
        group by 1, 2),
      extras as (
        select fo.property_id, fl.date, sum(fl.amount_minor) as minor from folio fo join folio_line fl on fl.folio_id = fo.id
        where fo.property_id in ${homes} and fl.date >= ${from} and fl.date <= ${to} and fl.kind not in ('room', 'room_revenue', 'payment', 'deposit')
        group by 1, 2),
      booked as (
        select property_id, booked_date as date, count(*) as n from fact_booking
        where property_id in ${homes} and booked_date >= ${from} and booked_date <= ${to} group by 1, 2),
      cancelled as (
        select property_id, cancelled_date as date, count(*) as n from fact_booking
        where property_id in ${homes} and cancelled_date >= ${from} and cancelled_date <= ${to} group by 1, 2),
      arrivals as (
        select property_id, arrival_date as date, count(*) as n, count(*) filter (where status = 'no_show') as no_shows from fact_booking
        where property_id in ${homes} and arrival_date >= ${from} and arrival_date <= ${to} and status <> 'cancelled' group by 1, 2)
      insert into agg_daily_kpi (org_id, property_id, date, rooms_available, rooms_sold, room_revenue_minor, total_revenue_minor, commission_minor, withheld_tax_minor, bookings_created, cancellations, arrivals, no_shows, direct_nights, currency, computed_at)
      select p.org_id, p.id, d.date,
             greatest(0, coalesce(r.n, 0) - coalesce(c.n, 0)),
             coalesce(n.sold, 0), coalesce(n.revenue, 0), coalesce(n.revenue, 0) + coalesce(e.minor, 0),
             coalesce(n.commission, 0), coalesce(n.withheld, 0),
             coalesce(bk.n, 0), coalesce(x.n, 0), coalesce(a.n, 0), coalesce(a.no_shows, 0), coalesce(n.direct, 0),
             p.currency, now()
      from property p join begins on begins.id = p.id join days d on d.date >= begins.day
      left join rooms r on r.property_id = p.id
      left join closed c on c.property_id = p.id and c.date = d.date
      left join nights n on n.property_id = p.id and n.date = d.date
      left join extras e on e.property_id = p.id and e.date = d.date
      left join booked bk on bk.property_id = p.id and bk.date = d.date
      left join cancelled x on x.property_id = p.id and x.date = d.date
      left join arrivals a on a.property_id = p.id and a.date = d.date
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
              or b.arrival_date < (select min(first.date) from agg_daily_kpi first where first.property_id = b.property_id))`,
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
      sql`select channel, count(*)::int as nights, sum(room_revenue_minor) as revenue, sum(commission_minor) as commission, bool_or(commission_estimated) as estimated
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

  async leadTimes(from: string, to: string): Promise<Array<{ channel: string; leadDays: number }>> {
    const rows = await rawRows<{ channel: string; lead_days: number }>(
      this.tx,
      sql`select channel, lead_days from fact_booking where org_id = ${this.orgId} and booked_date >= ${from} and booked_date < ${to} and status <> 'cancelled'`,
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
      sql`select dd.date::date::text as date, greatest(0, coalesce((select sum(rt.count_of_rooms) from room_type rt where rt.property_id = ${propertyId}), 0)
             - coalesce((select count(*) from unit_block ub where ub.property_id = ${propertyId} and ub.cancelled_at is null and ub.reduces_availability and ub.reason in ('maintenance', 'renovation') and ub.date_from <= dd.date and ub.date_to > dd.date), 0))::int as available,
             coalesce((select count(*) from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id where b.property_id = ${propertyId} and b.status <> 'cancelled' and d.status = 'confirmed' and d.date = dd.date), 0)::int as sold,
             coalesce((select sum(d.amount_minor) from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id where b.property_id = ${propertyId} and b.status <> 'cancelled' and d.status = 'confirmed' and d.date = dd.date), 0) as revenue,
             (select currency from property where id = ${propertyId}) as currency
          from (select generate_series(${from.toString()}::date, ${to}::date - 1, interval '1 day')::date as date) dd`,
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

  // ---- today (realtime deltas off operational tables) -----------------------------------------

  async today(
    today: string,
    propertyIds?: string[] | null,
  ): Promise<{
    arrivals: number;
    departures: number;
    inHouse: number;
    occupancyTonightBps: number | null;
    roomsAvailable: number;
    roomsSoldTonight: number;
    revenueTodayMinor: number;
    recentBookings: Array<{
      id: string;
      propertyTitle: string;
      channel: string;
      arrivalDate: string;
      departureDate: string;
      totalMinor: number;
      currency: string;
      createdAt: string;
    }>;
  }> {
    const scope = propertyIds ? sql`and b.property_id = any(${uuids(propertyIds)})` : sql``;
    const [c] = await rawRows<{
      arrivals: number;
      departures: number;
      in_house: number;
      revenue: number;
    }>(
      this.tx,
      sql`select count(*) filter (where b.arrival_date = ${today} and b.status <> 'cancelled')::int as arrivals,
                 count(*) filter (where b.departure_date = ${today} and b.status <> 'cancelled')::int as departures,
                 count(*) filter (where b.arrival_date <= ${today} and b.departure_date > ${today} and b.status <> 'cancelled')::int as in_house,
                 coalesce((select sum(d.amount_minor) from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b2 on b2.id = br.booking_id where b2.org_id = ${this.orgId} and b2.status <> 'cancelled' and d.status = 'confirmed' and d.date = ${today} ${propertyIds ? sql`and b2.property_id = any(${uuids(propertyIds)})` : sql``}), 0) as revenue
          from booking b where b.org_id = ${this.orgId} ${scope}`,
    );
    const [inv] = await rawRows<{ available: number }>(
      this.tx,
      sql`select coalesce(sum(rt.count_of_rooms), 0)::int as available from room_type rt join property p on p.id = rt.property_id where p.org_id = ${this.orgId} and p.archived_at is null ${propertyIds ? sql`and p.id = any(${uuids(propertyIds)})` : sql``}`,
    );
    const recent = await rawRows<{
      id: string;
      property_title: string;
      ota_name: string | null;
      arrival_date: string;
      departure_date: string;
      total_amount_minor: number;
      currency: string;
      created_at: string;
    }>(
      this.tx,
      sql`select b.id, p.title as property_title, b.ota_name, b.arrival_date::text, b.departure_date::text, b.total_amount_minor, b.currency, b.created_at::text from booking b join property p on p.id = b.property_id
          where b.org_id = ${this.orgId} and b.created_at > now() - interval '24 hours' ${scope} order by b.created_at desc limit 20`,
    );
    const sold = num(c?.in_house);
    const available = num(inv?.available);
    return {
      arrivals: num(c?.arrivals),
      departures: num(c?.departures),
      inHouse: sold,
      roomsAvailable: available,
      roomsSoldTonight: sold,
      occupancyTonightBps: available > 0 ? Math.round((sold * 10_000) / available) : null,
      revenueTodayMinor: num(c?.revenue),
      recentBookings: recent.map((r) => ({
        id: r.id,
        propertyTitle: r.property_title,
        channel: r.ota_name ?? "direct",
        arrivalDate: r.arrival_date,
        departureDate: r.departure_date,
        totalMinor: num(r.total_amount_minor),
        currency: r.currency,
        createdAt: r.created_at,
      })),
    };
  }

  /**
   * What Today writes under each number and row (design canvas, November 2026): how many arrivals
   * have their check-in form done, same-day changeovers, revenue on the same weekday last week,
   * when a channel last accepted a push, and the first item behind each "Needs you" count so the
   * row can say which booking, owner or property it means.
   */
  async todayDetails(today: string, propertyIds?: string[] | null): Promise<TodayDetails> {
    const pscope = (col: string) =>
      propertyIds ? sql`and ${sql.raw(col)} = any(${uuids(propertyIds)})` : sql``;
    const [c] = await rawRows<{
      forms_done: number;
      changeovers: number;
      revenue_last_week: number;
      last_sync: string | null;
      oldest_breaching: string | null;
      changeover_no_cleaner: number;
      failed_payouts: number;
      statements_to_review: number;
      any_booking: boolean;
    }>(
      this.tx,
      sql`select
        (select count(*) from booking b join pre_checkin pc on pc.booking_id = b.id where b.org_id = ${this.orgId} and b.status <> 'cancelled' and b.arrival_date = ${today} and pc.completed_at is not null ${pscope("b.property_id")})::int as forms_done,
        (select count(*) from turnover_task t where t.org_id = ${this.orgId} and t.date = ${today} and t.is_same_day and t.cancelled_at is null ${pscope("t.property_id")})::int as changeovers,
        coalesce((select sum(d.amount_minor) from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id where b.org_id = ${this.orgId} and b.status <> 'cancelled' and d.status = 'confirmed' and d.date = ${today}::date - 7 ${pscope("b.property_id")}), 0)::bigint as revenue_last_week,
        greatest((select max(synced_at) from rate_day where org_id = ${this.orgId}), (select max(synced_at) from availability_day where org_id = ${this.orgId}))::text as last_sync,
        (select min(last_inbound_at)::text from message_thread where org_id = ${this.orgId} and state = 'open' and last_inbound_at is not null and (last_outbound_at is null or last_outbound_at < last_inbound_at)) as oldest_breaching,
        (select count(*) from turnover_task t where t.org_id = ${this.orgId} and t.date = ${today} and t.is_same_day and t.cancelled_at is null and t.assignee_id is null and t.crew_id is null ${pscope("t.property_id")})::int as changeover_no_cleaner,
        (select count(*) from owner_payout where org_id = ${this.orgId} and state = 'failed')::int as failed_payouts,
        (select count(*) from owner_statement where org_id = ${this.orgId} and state = 'draft')::int as statements_to_review,
        exists (select 1 from booking where org_id = ${this.orgId}) as any_booking`,
    );
    const first = async <T>(q: ReturnType<typeof sql>): Promise<T | null> =>
      ((await rawRows<T & Record<string, unknown>>(this.tx, q))[0] as T | undefined) ?? null;
    const unmapped = await first<{
      property_title: string;
      ota_name: string | null;
      arrival_date: string;
      nights: number;
      id: string;
    }>(
      sql`select b.id, p.title as property_title, b.ota_name, b.arrival_date::text, (b.departure_date - b.arrival_date)::int as nights
          from booking b join property p on p.id = b.property_id
          where b.org_id = ${this.orgId} and b.mapping_state <> 'mapped' and b.status <> 'cancelled' ${pscope("b.property_id")}
          order by b.arrival_date limit 1`,
    );
    const unassigned = await first<{
      property_title: string;
      ota_name: string | null;
      arrival_date: string;
      nights: number;
      id: string;
    }>(
      sql`select b.id, p.title as property_title, b.ota_name, b.arrival_date::text, (b.departure_date - b.arrival_date)::int as nights
          from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.kind <> 'single_unit' and br.assigned_unit_id is null
            and b.arrival_date >= ${today} and b.arrival_date < ${today}::date + 7 ${pscope("b.property_id")}
          order by b.arrival_date limit 1`,
    );
    const changeover = await first<{
      property_title: string;
      window_from: string;
      window_to: string;
    }>(
      sql`select p.title as property_title, t.window_from::text, t.window_to::text
          from turnover_task t join property p on p.id = t.property_id
          where t.org_id = ${this.orgId} and t.date = ${today} and t.is_same_day and t.cancelled_at is null and t.assignee_id is null and t.crew_id is null ${pscope("t.property_id")}
          order by t.window_from limit 1`,
    );
    const payout = await first<{
      owner_name: string;
      amount_minor: number;
      currency: string;
      failure_reason: string | null;
    }>(
      sql`select o.name as owner_name, op.amount_minor, op.currency, op.failure_reason
          from owner_payout op join owner o on o.id = op.owner_id
          where op.org_id = ${this.orgId} and op.state = 'failed' order by op.updated_at desc limit 1`,
    );
    const statement = await first<{
      id: string;
      owner_name: string;
      net_due: number | null;
      currency: string;
      period_from: string;
    }>(
      sql`select st.id, o.name as owner_name, (st.totals->>'netDue')::bigint as net_due, st.currency, st.period_from::text
          from owner_statement st join owner o on o.id = st.owner_id
          where st.org_id = ${this.orgId} and st.state = 'draft' order by st.period_from desc limit 1`,
    );
    const arrivals = await rawRows<{
      booking_id: string;
      form_done: boolean;
      arrival_time: string | null;
      code_sent: boolean;
      adults: number;
    }>(
      this.tx,
      sql`select b.id as booking_id,
                 coalesce((select sum(coalesce((br.occupancy->>'adults')::int, 0)) from booking_room br where br.booking_id = b.id), 0)::int as adults,
                 (pc.completed_at is not null) as form_done,
                 pc.arrival_time,
                 exists (select 1 from access_credential ac where ac.booking_id = b.id and ac.revoked_at is null and ac.delivery_state = 'delivered') as code_sent
          from booking b left join pre_checkin pc on pc.booking_id = b.id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and b.arrival_date = ${today} ${pscope("b.property_id")}`,
    );
    const [city] = await rawRows<{ city: string | null; n: number }>(
      this.tx,
      sql`select max(address->>'city') as city, count(distinct nullif(address->>'city', ''))::int as n
          from property where org_id = ${this.orgId} and archived_at is null ${pscope("id")}`,
    );
    return {
      anyBooking: Boolean(c?.any_booking),
      arrivalsFormsDone: num(c?.forms_done),
      sameDayChangeovers: num(c?.changeovers),
      revenueSameDayLastWeekMinor: num(c?.revenue_last_week),
      lastSyncAt: c?.last_sync ?? null,
      oldestBreachingSince: c?.oldest_breaching ?? null,
      city: city && num(city.n) === 1 ? (city.city ?? null) : null,
      unmapped: unmapped
        ? {
            bookingId: unmapped.id,
            propertyTitle: unmapped.property_title,
            channel: unmapped.ota_name,
            arrivalDate: unmapped.arrival_date,
            nights: num(unmapped.nights),
          }
        : null,
      unassigned: unassigned
        ? {
            bookingId: unassigned.id,
            propertyTitle: unassigned.property_title,
            channel: unassigned.ota_name,
            arrivalDate: unassigned.arrival_date,
            nights: num(unassigned.nights),
          }
        : null,
      changeoverNoCleaner: {
        count: num(c?.changeover_no_cleaner),
        first: changeover
          ? {
              propertyTitle: changeover.property_title,
              from: changeover.window_from,
              to: changeover.window_to,
            }
          : null,
      },
      failedPayouts: {
        count: num(c?.failed_payouts),
        first: payout
          ? {
              ownerName: payout.owner_name,
              amountMinor: num(payout.amount_minor),
              currency: payout.currency,
              reason: payout.failure_reason,
            }
          : null,
      },
      statementsToReview: {
        count: num(c?.statements_to_review),
        first: statement
          ? {
              statementId: statement.id,
              ownerName: statement.owner_name,
              netDueMinor: statement.net_due === null ? null : num(statement.net_due),
              currency: statement.currency,
              periodFrom: statement.period_from,
            }
          : null,
      },
      arrivals: arrivals.map((a) => ({
        bookingId: a.booking_id,
        formDone: Boolean(a.form_done),
        arrivalTime: a.arrival_time,
        codeSent: Boolean(a.code_sent),
        adults: num(a.adults),
      })),
    };
  }

  /** The action queue (spec 11 §11.2): what needs a human now. */
  async actionQueue(today: string): Promise<{
    unmapped: number;
    failedCells: number;
    conflictedCells: number;
    pendingCells: number;
    unassignedArrivals: number;
    breachingMessages: number;
    unackedRevisions: number;
    openAlerts: number;
    expiringCards: number;
    openDisputes: number;
  }> {
    const [r] = await rawRows<Record<string, number>>(
      this.tx,
      sql`select
        (select count(*) from booking where org_id = ${this.orgId} and mapping_state <> 'mapped' and status <> 'cancelled')::int as unmapped,
        (select count(*) from rate_day where org_id = ${this.orgId} and sync_state = 'failed')::int + (select count(*) from availability_day where org_id = ${this.orgId} and sync_state = 'failed')::int as failed_cells,
        (select count(*) from rate_day where org_id = ${this.orgId} and sync_state = 'conflicted')::int + (select count(*) from availability_day where org_id = ${this.orgId} and sync_state = 'conflicted')::int as conflicted_cells,
        (select count(*) from rate_day where org_id = ${this.orgId} and sync_state = 'pending')::int + (select count(*) from availability_day where org_id = ${this.orgId} and sync_state = 'pending')::int as pending_cells,
        (select count(*) from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.kind <> 'single_unit' and br.assigned_unit_id is null and b.arrival_date >= ${today} and b.arrival_date < ${today}::date + 7)::int as unassigned_arrivals,
        (select count(*) from message_thread where org_id = ${this.orgId} and state = 'open' and first_response_due_at < now() and (last_outbound_at is null or last_outbound_at < last_inbound_at))::int as breaching_messages,
        (select count(*) from booking_revision where org_id = ${this.orgId} and acked_at is null and received_at < now() - interval '15 minutes')::int as unacked_revisions,
        (select count(*) from alert where org_id = ${this.orgId} and state = 'open')::int as open_alerts,
        (select count(*) from payment_instrument where org_id = ${this.orgId} and vcc_effective_to is not null and vcc_effective_to < now() + interval '7 days' and vcc_effective_to > now())::int as expiring_cards,
        (select count(*) from owner_statement where org_id = ${this.orgId} and dispute_state = 'open')::int as open_disputes`,
    );
    return {
      unmapped: num(r?.unmapped),
      failedCells: num(r?.failed_cells),
      conflictedCells: num(r?.conflicted_cells),
      pendingCells: num(r?.pending_cells),
      unassignedArrivals: num(r?.unassigned_arrivals),
      breachingMessages: num(r?.breaching_messages),
      unackedRevisions: num(r?.unacked_revisions),
      openAlerts: num(r?.open_alerts),
      expiringCards: num(r?.expiring_cards),
      openDisputes: num(r?.open_disputes),
    };
  }

  // ---- alert inputs (spec 11 §11.4) -----------------------------------------------------------------

  async nearDates(
    today: string,
    days: number,
  ): Promise<Array<NearNight & { propertyId: string; propertyTitle: string; rooms: number }>> {
    const rows = await rawRows<{
      propertyId: string;
      propertyTitle: string;
      rooms: number;
      date: string;
      occupancyBps: number | null;
      daysOut: number;
      left: number;
    }>(
      this.tx,
      sql`select k.property_id as "propertyId", p.title as "propertyTitle", k.date::text,
            (select coalesce(sum(rt.count_of_rooms), 0) from room_type rt where rt.property_id = p.id)::int as rooms,
            case when k.rooms_available > 0 then round(k.rooms_sold::numeric * 10000 / k.rooms_available)::int end as "occupancyBps",
            (k.date - ${today}::date)::int as "daysOut",
            coalesce((select sum(greatest(a.available, 0)) from availability_day a join room_type rt on rt.id = a.room_type_id
              where rt.property_id = p.id and a.date = k.date), greatest(k.rooms_available - k.rooms_sold, 0))::int as left
          from agg_daily_kpi k join property p on p.id = k.property_id
          where k.org_id = ${this.orgId} and k.date >= ${today} and k.date < ${today}::date + ${days}::int and p.state = 'live'`,
    );
    return rows.map((r) => ({
      ...r,
      rooms: num(r.rooms),
      occupancyBps: r.occupancyBps === null ? null : num(r.occupancyBps),
      daysOut: num(r.daysOut),
      left: num(r.left),
    }));
  }

  /**
   * How long each connected channel has brought nothing, and how often it did before: `usualDays` is
   * the average between two of its bookings over the year before the last one, by the day the channel
   * took them. Not the booking site: it has no connection that could break unnoticed.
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
    const rows = await rawRows<{
      id: string;
      property_id: string;
      title: string;
      adapter_code: string;
      created_at: string;
      last: string | null;
      bookings: number;
      usual_days: number | null;
    }>(
      this.tx,
      sql`with made as (
            select b.property_id, b.channel_connection_id, lower(b.ota_name) as ota, ${MADE_AT} as at
            from booking b where b.org_id = ${this.orgId} and b.created_at > now() - interval '3 years'),
          connections as (
            select c.id, c.property_id, p.title, c.adapter_code, c.created_at from channel_connection c join property p on p.id = c.property_id
            where c.org_id = ${this.orgId} and c.state = 'active' and c.archived_at is null and c.adapter_code <> 'direct'),
          brought as (
            select c.id, m.at, max(m.at) over (partition by c.id) as last from connections c
            join made m on m.property_id = c.property_id
              and (m.channel_connection_id = c.id or m.ota like '%' || lower(split_part(c.adapter_code, '_', 1)) || '%'))
          select c.id, c.property_id, c.title, c.adapter_code, c.created_at::text, max(b.last)::text as last,
                 count(b.at)::int as bookings,
                 (extract(epoch from (max(b.at) - min(b.at))) / 86400 / nullif(count(b.at) - 1, 0))::float8 as usual_days
          from connections c left join brought b on b.id = c.id and b.at > b.last - interval '365 days'
          group by c.id, c.property_id, c.title, c.adapter_code, c.created_at order by c.id`,
    );
    return rows.map((r) => ({
      connectionId: r.id,
      propertyId: r.property_id,
      propertyTitle: r.title,
      channel: r.adapter_code,
      activeSince: r.created_at,
      lastBookingAt: r.last,
      bookings: num(r.bookings),
      usualDays: r.usual_days === null ? null : Number(r.usual_days),
    }));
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

  /**
   * Nights from today on that a channel refused, that read back different there, and that have
   * waited for half an hour: a push that is under way is no news.
   */
  async syncHealthByProperty(): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      failed: number;
      conflicted: number;
      waiting: number;
    }>
  > {
    const cells = (table: SQL) => sql`(
      select count(*) filter (where c.sync_state = 'failed') as failed,
             count(*) filter (where c.sync_state = 'conflicted') as conflicted,
             count(*) filter (where c.sync_state in ('pending', 'in_flight') and c.updated_at < now() - interval '30 minutes') as waiting
      from ${table} c where c.property_id = p.id and c.sync_state in ('failed', 'conflicted', 'pending', 'in_flight')
        and c.date >= ${dayThere(sql`now()`)})`;
    const rows = await rawRows<{
      id: string;
      title: string;
      failed: number;
      conflicted: number;
      waiting: number;
    }>(
      this.tx,
      sql`select p.id, p.title, (r.failed + a.failed)::int as failed, (r.conflicted + a.conflicted)::int as conflicted, (r.waiting + a.waiting)::int as waiting
          from property p cross join lateral ${cells(sql`rate_day`)} r cross join lateral ${cells(sql`availability_day`)} a
          where p.org_id = ${this.orgId} and p.state = 'live' and p.archived_at is null`,
    );
    return rows.map((r) => ({
      propertyId: r.id,
      propertyTitle: r.title,
      failed: num(r.failed),
      conflicted: num(r.conflicted),
      waiting: num(r.waiting),
    }));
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
   * periods from `since` on. Where the two differ it says why: `follows` when the figures are right, a
   * stay has changed since the statement went out, and another statement will come to put it right.
   */
  async statementReconciliation(since: string): Promise<
    Array<{
      statementId: string;
      propertyId: string;
      propertyTitle: string;
      period: string;
      statementMinor: number;
      reportMinor: number;
      follows: boolean;
      currency: string;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      property_id: string;
      title: string;
      period_from: string;
      billed: number;
      restated: number;
      report: number;
      currency: string;
    }>(
      this.tx,
      // a correction is worth what the owner gets or gives back, and says what it did to the
      // accommodation: all of it since the statement, so the last one of a stay speaks for those before
      // it. One written before December 2026 is the accommodation itself, a line for every night.
      sql`with restated as (
            select l.basis->>'originStatementId' as statement_id, l.booking_id,
              coalesce(
                (array_agg((l.basis->>'accommodation')::bigint order by st2.period_from desc, l.seq desc)
                  filter (where l.basis->>'accommodation' is not null))[1],
                sum(l.amount_minor)) as amount
            from owner_statement_line l join owner_statement st2 on st2.id = l.statement_id
            where st2.org_id = ${this.orgId} and st2.state <> 'void' and l.kind = 'adjustment' and l.basis->>'kind' = 'restatement'
            group by 1, 2)
          select st.id, st.property_id, p.title, st.period_from::text, st.currency,
             coalesce((select sum(l.amount_minor) from owner_statement_line l where l.statement_id = st.id and l.kind = 'booking_revenue'), 0) as billed,
             coalesce((select sum(r.amount) from restated r where r.statement_id = st.id::text), 0) as restated,
             coalesce((select sum(f.room_revenue_minor) from jsonb_array_elements(st.segments) seg join fact_room_night f
               on f.property_id = st.property_id and f.status = 'confirmed' and f.date >= (seg->>'from')::date and f.date < (seg->>'to')::date), 0) as report
          from owner_statement st join property p on p.id = st.property_id
          join owner_agreement a on a.agreement_key = st.agreement_key and a.version = 1
          where st.org_id = ${this.orgId} and st.state in ('sent', 'paid') and a.unit_ids is null and st.period_from >= ${since}`,
    );
    const differ = rows.filter((r) => num(r.billed) + num(r.restated) !== num(r.report));
    const now = differ.length === 0 ? [] : await this.statementsNow(differ.map((r) => r.id));
    return rows.map((r) => {
      const today = now.find((n) => n.id === r.id);
      return {
        statementId: r.id,
        propertyId: r.property_id,
        propertyTitle: r.title,
        period: r.period_from.slice(0, 7),
        statementMinor: num(r.billed) + num(r.restated),
        reportMinor: num(r.report),
        follows: today !== undefined && today.more && num(today.booked) === num(r.report),
        currency: r.currency,
      };
    });
  }

  /** What the nights of a statement are worth as the reservations stand now, and whether its agreement goes on. */
  private statementsNow(
    ids: readonly string[],
  ): Promise<Array<{ id: string; booked: number; more: boolean }>> {
    return rawRows(
      this.tx,
      sql`select st.id,
             coalesce((select sum(d.amount_minor) from jsonb_array_elements(st.segments) seg
               join booking_room_day d on d.property_id = st.property_id and d.status = 'confirmed' and d.date >= (seg->>'from')::date and d.date < (seg->>'to')::date
               join booking_room br on br.id = d.booking_room_id
               join booking b on b.id = br.booking_id and b.mapping_state = 'mapped' and b.status <> 'cancelled'
               where not exists (select 1 from stay_state ss where ss.booking_id = b.id and ss.state = 'no_show')), 0) as booked,
             exists (select 1 from owner_agreement v where v.agreement_key = st.agreement_key and (v.effective_to is null or v.effective_to > st.period_to)) as more
          from owner_statement st where st.org_id = ${this.orgId} and st.id = any(${uuids(ids)})`,
    );
  }

  // ---- alerts -------------------------------------------------------------------------------------------

  async raise(candidates: readonly AlertCandidate[], today: string): Promise<number> {
    return (await this.raiseNew(candidates, today)).length;
  }

  /** The same, for callers that tell somebody: only the keys nobody has heard of yet. */
  async raiseNew(candidates: readonly AlertCandidate[], today: string): Promise<string[]> {
    const raised: string[] = [];
    for (const c of candidates) {
      const [open] = await rawRows<{ id: string }>(
        this.tx,
        sql`select id from alert where org_id = ${this.orgId} and type = ${c.type} and key = ${c.key} and state in ('open', 'acknowledged') limit 1`,
      );
      if (open) {
        // ALRT-1: one live alert per condition, and it says how the condition is today
        await this.tx.execute(
          sql`update alert set severity = ${c.severity}, title = ${c.title}, detail = ${c.detail}, link = ${c.link}, facts = ${JSON.stringify(c.facts)}::jsonb
            where id = ${open.id} and (title, detail, facts) is distinct from (${c.title}, ${c.detail}, ${JSON.stringify(c.facts)}::jsonb)`,
        );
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
          severity: c.severity,
          title: c.title,
          detail: c.detail,
          link: c.link,
          facts: c.facts,
          raisedOn: today,
        })
        .onConflictDoNothing({
          target: [s.alert.orgId, s.alert.type, s.alert.key, s.alert.raisedOn],
        })
        .returning({ id: s.alert.id });
      if (rows.length > 0) raised.push(c.key);
    }
    return raised;
  }

  /** The condition behind one alert is over. */
  async resolveAlert(type: string, key: string): Promise<void> {
    await this.tx.execute(
      sql`update alert set state = 'resolved', resolved_at = now()
        where org_id = ${this.orgId} and type = ${type} and key = ${key} and state in ('open', 'acknowledged')`,
    );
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
      facts: AlertFacts | null;
      state: string;
      raised_on: string;
      created_at: string;
    }>(
      this.tx,
      sql`select id, property_id, type, key, severity, title, detail, link, facts, state, raised_on::text, created_at::text from alert where org_id = ${this.orgId} ${state ? sql`and state = ${state}` : sql``} order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end, created_at desc limit ${limit}`,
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
      facts: r.facts,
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
  async resolveStale(type: string, liveKeys: readonly string[]): Promise<number> {
    const r = await this.tx.execute(
      sql`update alert set state = 'resolved', resolved_at = now() where org_id = ${this.orgId} and type = ${type} and state in ('open', 'acknowledged') and not (key = any(${sql`array[${sql.join(
        [...liveKeys, "__none__"].map((k) => sql`${k}::text`),
        sql`, `,
      )}]`}))`,
    );
    return num((r as { rowCount?: number }).rowCount);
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
