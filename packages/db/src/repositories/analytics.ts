import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  byText,
  DateRange,
  Id,
  LocalDate,
  nightsByMonth,
  yearBefore,
  type DailyFact,
  type OnTheBooks,
  type ChannelRow,
  type AlertCandidate,
  type AlertFacts,
  type AlertType,
  type Cadence,
  type ReportKey,
  type ReportLanguage,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { comesSql, nobodyCameSql } from "./absent.js";
import { ARRIVAL_HOUR } from "./told.js";
import { BOOKED_AT } from "./booked-at.js";
import { channelCodeSql, usualCommissionSql } from "./channel-sql.js";
import { byDay, onDay, ROOMS_IN, roomsIn, roomsPerNight, WHOLES } from "./inventory.js";
import { CARD_RUNS_OUT } from "./reservations.js";

const num = (v: unknown): number => Number(v ?? 0);

/** Nights that are booked, and what they bring. */
interface Booked {
  nights: number;
  revenueMinor: number;
}
const NOTHING: Booked = { nights: 0, revenueMinor: 0 };

/** The alerts of one listing, or of all of them. */
const ofProperty = (propertyId?: string): SQL =>
  propertyId ? sql`and property_id = ${propertyId}` : sql``;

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
  /** Whether any booking site is connected at all. */
  anyChannel: boolean;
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
  /** Every stay that starts or ends today, by booking id. */
  stays: Map<string, TodayStay>;
}

/** What is still open for a guest who arrives or leaves today. */
export interface TodayStay {
  formDone: boolean;
  arrivalTime: string | null;
  codeSent: boolean;
  /** The cleaning after a guest who leaves today, where one is planned. */
  cleaning: {
    state: string;
    who: string | null;
    until: string;
    /** Somebody else arrives today. */
    sameDay: boolean;
  } | null;
}

export interface DailyFactRow extends DailyFact {
  propertyId: string;
  currency: string;
}

/** Facts added up: of one day, one month or one listing, whichever was asked for. */
export interface FactSum extends DailyFact {
  key: string;
  currency: string;
  /** On how many days a listing was there. */
  days: number;
  /** On every day that was asked for: a month somebody joined in is not one to compare with. */
  whole: boolean;
}

/** Which listings: all of them, some, or those of one currency. */
export interface FactScope {
  propertyIds?: string[] | null;
  currency?: string | null;
}

/** The listings a question is about, on `alias`.property_id: some of them, those of one currency, or all. */
export const ofListings = (alias: string, orgId: string, f: FactScope): SQL => {
  const at = sql.raw(`${alias}.property_id`);
  return sql`${f.propertyIds ? sql`and ${at} = any(${uuids(f.propertyIds)})` : sql``}
    ${f.currency ? sql`and ${at} in (select pc.id from property pc where pc.org_id = ${orgId} and pc.currency = ${f.currency})` : sql``}`;
};

export interface ChannelSum extends ChannelRow {
  currency: string;
  reservations: number;
  /** Some of the commission is what the channel said it takes. */
  commissionReported: boolean;
}

interface FactColumns {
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
}

const factOf = (r: FactColumns, date: string): DailyFact & { currency: string } => ({
  date,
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
});

export interface PropertyLeagueRow {
  propertyId: string;
  title: string;
  currency: string;
  facts: DailyFact[];
  budgetRoomRevenueMinor: number | null;
}

/** What one listing is meant to earn in the nights of a month. */
export interface MonthBudget {
  propertyId: string;
  /** "2026-12" */
  month: string;
  currency: string;
  roomRevenueMinor: number;
}

export type ReportScheduleRow = typeof s.reportSchedule.$inferSelect;

export interface AlertRow {
  id: string;
  propertyId: string | null;
  propertyTitle: string | null;
  type: string;
  key: string;
  severity: string;
  title: string;
  detail: string;
  link: string;
  /** What the sentence is made of, to say it in the reader's language. */
  facts: AlertFacts;
  state: string;
  raisedOn: string;
  createdAt: string;
}

/** Rollups, KPI reads, snapshots, alerts, budgets and report schedules (spec 11 §11.5). */
export class DrizzleAnalyticsRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- rollups ---------------------------------------------------------------------------------

  /**
   * Recompute facts and the daily aggregate for every property of the org over
   * [from, to]. Idempotent: rows in the range are replaced from operational
   * tables, so a cancellation restates its original stay date (spec 11 §11.5).
   */
  async rebuild(
    from: string,
    to: string,
  ): Promise<{ nights: number; bookings: number; days: number }> {
    const count = (r: unknown) =>
      num((r as { rowCount?: number }).rowCount ?? (Array.isArray(r) ? r.length : 0));
    /**
     * The bookings with a night in the range, read once each: the channel, the day it was made and
     * what the channel takes. Everything else is looked up from here by index, so that it does not
     * matter how few rows the database expects.
     */
    const stays = sql`stays as materialized (
        select x.*, (x.commission is null and x.usual > 0 and x.total > 0) as estimated,
               coalesce(x.commission, round(x.total * x.usual / 10000.0)) as takes
        from (select b.id, b.org_id, b.property_id, b.arrival_date, b.departure_date, b.currency, b.total_amount_minor as total, b.last_revision_id,
                     -- a channel that hears of a no-show cancels the booking: it stays a no-show here
                     case when ${nobodyCameSql()} then 'no_show' when b.status = 'cancelled' then 'cancelled' else 'confirmed' end as status,
                     -- a channel that says nothing sends a zero
                     nullif(b.ota_commission_minor, 0) as commission,
                     c.channel, c.booked_on, ${usualCommissionSql(sql`c.channel`, sql`c.booked_on`)} as usual,
                     (coalesce(b.last_revision_inserted_at::timestamp at time zone 'utc', b.updated_at) at time zone p.timezone)::date as last_change
              from booking b join property p on p.id = b.property_id
              cross join lateral (select ${channelCodeSql("b.ota_name")} as channel, (${BOOKED_AT} at time zone p.timezone)::date as booked_on offset 0) c
              where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.departure_date > ${from} and b.arrival_date <= ${to}) x)`;
    await this.tx.execute(
      sql`delete from fact_room_night where org_id = ${this.orgId} and date >= ${from} and date <= ${to}`,
    );
    const nights = await this.tx.execute(sql`
      insert into fact_room_night (org_id, property_id, booking_id, date, room_type_id, rooms, channel, status, room_revenue_minor, commission_minor, commission_estimated, withheld_tax_minor, lead_days, is_direct, currency)
      with ${WHOLES}, ${ROOMS_IN}, ${stays},
      nights as (
        -- the property the night was slept in: a guest may have been moved since. What counts are the
        -- rooms somebody has; a night nobody has keeps what it would have been
        select x.id, x.date, min(x.property_id::text)::uuid as property_id, min(x.room_type_id::text)::uuid as room_type_id,
               coalesce(sum(x.rooms) filter (where x.status = 'confirmed'), sum(x.rooms) filter (where x.status = 'no_show'), sum(x.rooms)) as rooms,
               coalesce(sum(x.amount) filter (where x.status = 'confirmed'), sum(x.amount) filter (where x.status = 'no_show'), sum(x.amount)) as revenue,
               case when bool_or(x.status = 'confirmed') then 'confirmed' when bool_or(x.status = 'no_show') then 'no_show' else 'cancelled' end as status,
               x.org_id, x.channel, x.total, x.takes, x.estimated, x.lead, x.currency, x.last_revision_id
        from (select s.id, d.date, d.property_id, d.room_type_id, ${roomsIn("d.room_type_id")} as rooms, d.amount_minor as amount, d.status,
                     s.org_id, s.channel, s.total, s.takes, s.estimated, s.arrival_date - s.booked_on as lead, s.currency, s.last_revision_id
              from stays s join booking_room br on br.booking_id = s.id
              join booking_room_day d on d.booking_room_id = br.id and d.date >= ${from} and d.date <= ${to} offset 0) x
        group by x.id, x.date, x.org_id, x.channel, x.total, x.takes, x.estimated, x.lead, x.currency, x.last_revision_id)
      select n.org_id, n.property_id, n.id, n.date, n.room_type_id, n.rooms, n.channel, n.status, n.revenue,
             case when n.total > 0 then round(n.revenue * n.takes / n.total) else 0 end, n.estimated,
             case when n.total > 0 then round(n.revenue * coalesce((
               select sum(round((t->>'amount')::numeric)) from booking_revision r cross join lateral jsonb_array_elements(coalesce(r.normalised->'taxes', '[]'::jsonb)) t
               where r.booking_id = n.id and r.channex_revision_id = n.last_revision_id::text and (t->>'withheldByOta')::boolean and (t->>'isInclusive')::boolean), 0) / n.total) else 0 end,
             n.lead, n.channel = 'direct', n.currency
      from nights n`);
    await this.tx.execute(
      sql`delete from fact_booking where org_id = ${this.orgId} and booking_id in (select id from booking where org_id = ${this.orgId} and departure_date > ${from} and arrival_date <= ${to})`,
    );
    const bookings = await this.tx.execute(sql`
      insert into fact_booking (org_id, property_id, booking_id, channel, booked_date, arrival_date, departure_date, nights, status, total_minor, room_revenue_minor, commission_minor, lead_days, cancelled_date, currency)
      with ${stays}
      select s.org_id, s.property_id, s.id, s.channel, s.booked_on, s.arrival_date, s.departure_date, s.departure_date - s.arrival_date, s.status, s.total,
             coalesce((select sum(d.amount_minor) from booking_room br join booking_room_day d on d.booking_room_id = br.id where br.booking_id = s.id and d.status = 'confirmed'), 0),
             coalesce(s.commission, 0), s.arrival_date - s.booked_on, case when s.status = 'cancelled' then s.last_change end, s.currency
      from stays s`);
    await this.tx.execute(
      sql`delete from agg_daily_kpi where org_id = ${this.orgId} and date >= ${from} and date <= ${to}`,
    );
    const days = await this.tx.execute(sql`
      insert into agg_daily_kpi (org_id, property_id, date, rooms_available, rooms_sold, room_revenue_minor, total_revenue_minor, commission_minor, withheld_tax_minor, bookings_created, cancellations, arrivals, no_shows, direct_nights, currency, computed_at)
      with ${roomsPerNight({ where: sql`p.org_id = ${this.orgId} and p.archived_at is null`, from, to, closed: "repairs" })},
      -- a tax is the town's or the state's money, never revenue
      ${byDay(
        "extras",
        sql`select fo.property_id, fl.date, sum(fl.amount_minor) as n
        from folio_line fl join folio fo on fo.id = fl.folio_id join property p on p.id = fo.property_id
        where fo.org_id = ${this.orgId} and fo.currency = p.currency and fl.date >= ${from} and fl.date <= ${to}
          and fl.kind not in ('room', 'room_revenue', 'payment', 'deposit', 'tax', 'tourist_tax') group by 1, 2`,
      )},
      ${byDay(
        "gone",
        sql`select property_id, cancelled_date as date, count(*) as n from fact_booking
        where org_id = ${this.orgId} and cancelled_date >= ${from} and cancelled_date <= ${to} group by 1, 2`,
      )},
      -- a listing counts from the day it joined, or from its first stay when that was earlier: nobody
      -- could sleep there before. One value to look a listing up in, like rooms_in above.
      joined as materialized (select jsonb_object_agg(p.id::text, least((p.created_at at time zone p.timezone)::date,
                  (select min(b.arrival_date) from booking b where b.property_id = p.id and b.status <> 'cancelled'))) as days
                from property p where p.org_id = ${this.orgId})
      select p.org_id, p.id, dd.date, dd.available, coalesce(sold.rooms, 0), coalesce(sold.revenue, 0), coalesce(sold.revenue, 0) + ${onDay("extras", "dd")},
             coalesce(sold.commission, 0), coalesce(sold.withheld, 0), made.n, ${onDay("gone", "dd")}, came.n, came.no_shows,
             coalesce(sold.direct, 0), p.currency, now()
      from rooms dd join property p on p.id = dd.property_id
      -- a day is counted in the listing's own currency: a stay sold in another one adds its nights, not its amount
      cross join lateral (
        select sum(f.rooms) as rooms, sum(f.room_revenue_minor) filter (where f.currency = p.currency) as revenue,
               sum(f.commission_minor) filter (where f.currency = p.currency) as commission, sum(f.withheld_tax_minor) filter (where f.currency = p.currency) as withheld,
               sum(f.rooms) filter (where f.is_direct) as direct
        from fact_room_night f where f.property_id = p.id and f.date = dd.date and f.status = 'confirmed' offset 0) sold
      cross join lateral (select count(*) as n from fact_booking f where f.property_id = p.id and f.booked_date = dd.date offset 0) made
      cross join lateral (
        select count(*) filter (where f.status <> 'cancelled') as n, count(*) filter (where f.status = 'no_show') as no_shows
        from fact_booking f where f.property_id = p.id and f.arrival_date = dd.date offset 0) came
      where dd.date >= ((select days from joined)->>(p.id::text))::date`);
    return { nights: count(nights), bookings: count(bookings), days: count(days) };
  }

  // ---- reads --------------------------------------------------------------------------------------

  private of(alias: string, f: FactScope): SQL {
    return ofListings(alias, this.orgId, f);
  }

  async daily(f: { from: string; to: string } & FactScope): Promise<DailyFactRow[]> {
    const rows = await rawRows<FactColumns & { property_id: string; date: string }>(
      this.tx,
      sql`select k.property_id, k.date::text, k.rooms_available, k.rooms_sold, k.room_revenue_minor, k.total_revenue_minor, k.commission_minor, k.withheld_tax_minor,
                 k.bookings_created, k.cancellations, k.arrivals, k.no_shows, k.direct_nights, k.currency
          from agg_daily_kpi k where k.org_id = ${this.orgId} and k.date >= ${f.from} and k.date < ${f.to} ${this.of("k", f)} order by k.property_id, k.date`,
    );
    return rows.map((r) => ({ propertyId: r.property_id, ...factOf(r, r.date) }));
  }

  /**
   * The facts added up by the database, per day, month or listing: a year of a large portfolio is
   * a hundred thousand rows here and a few there. One line per currency, `key` says of what.
   */
  async facts(
    f: { from: string; to: string; by: "day" | "month" | "property" } & FactScope,
  ): Promise<FactSum[]> {
    const key = {
      day: sql`k.date::text`,
      month: sql`to_char(k.date, 'YYYY-MM')`,
      property: sql`k.property_id::text`,
    }[f.by];
    const rows = await rawRows<FactColumns & { key: string; days: number }>(
      this.tx,
      sql`select ${key} as key, k.currency, count(distinct k.date)::int as days, sum(k.rooms_available)::bigint as rooms_available, sum(k.rooms_sold)::bigint as rooms_sold,
                 sum(k.room_revenue_minor)::bigint as room_revenue_minor, sum(k.total_revenue_minor)::bigint as total_revenue_minor,
                 sum(k.commission_minor)::bigint as commission_minor, sum(k.withheld_tax_minor)::bigint as withheld_tax_minor,
                 sum(k.bookings_created)::bigint as bookings_created, sum(k.cancellations)::bigint as cancellations, sum(k.arrivals)::bigint as arrivals,
                 sum(k.no_shows)::bigint as no_shows, sum(k.direct_nights)::bigint as direct_nights
          from agg_daily_kpi k where k.org_id = ${this.orgId} and k.date >= ${f.from} and k.date < ${f.to} ${this.of("k", f)} group by 1, 2 order by 1, 2`,
    );
    const asked = DateRange.parse(f.from, f.to);
    const nights = f.by === "month" ? nightsByMonth(asked) : new Map<string, number>();
    return rows.map((r) => ({
      key: r.key,
      days: num(r.days),
      whole: f.by === "day" || num(r.days) === (nights.get(r.key) ?? asked.nights()),
      ...factOf(r, f.from),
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

  /** Every listing with its numbers and its budget for [from, to). */
  async league(from: string, to: string, f: FactScope = {}): Promise<PropertyLeagueRow[]> {
    const props = await rawRows<{ id: string; title: string; currency: string }>(
      this.tx,
      sql`select p.id, p.title, p.currency from property p where p.org_id = ${this.orgId} and p.archived_at is null
          ${f.propertyIds ? sql`and p.id = any(${uuids(f.propertyIds)})` : sql``} ${f.currency ? sql`and p.currency = ${f.currency}` : sql``} order by p.title, p.id`,
    );
    const facts = new Map(
      (await this.facts({ from, to, by: "property", ...f })).map((x) => [x.key, x]),
    );
    const planned = new Map<string, number>();
    for (const b of await this.budgets({ from, to, ...f }))
      planned.set(b.propertyId, (planned.get(b.propertyId) ?? 0) + b.roomRevenueMinor);
    return props.map((p) => {
      const own = facts.get(p.id);
      return {
        propertyId: p.id,
        title: p.title,
        currency: p.currency,
        facts: own ? [own] : [],
        budgetRoomRevenueMinor: planned.get(p.id) ?? null,
      };
    });
  }

  /** In which months of [from, to) each listing had rooms to sell. */
  async listingMonths(
    f: { from: string; to: string } & FactScope,
  ): Promise<Array<{ propertyId: string; month: string; currency: string }>> {
    const rows = await rawRows<{ property_id: string; month: string; currency: string }>(
      this.tx,
      sql`select k.property_id, to_char(k.date, 'YYYY-MM') as month, k.currency from agg_daily_kpi k
          where k.org_id = ${this.orgId} and k.date >= ${f.from} and k.date < ${f.to} and k.rooms_available > 0 ${this.of("k", f)} group by 1, 2, 3`,
    );
    return rows.map((r) => ({ propertyId: r.property_id, month: r.month, currency: r.currency }));
  }

  /**
   * What the listings are meant to earn in [from, to), by month. A budget is set for a whole month:
   * a period that holds twelve days of one is compared with twelve days of its budget.
   */
  async budgets(f: { from: string; to: string } & FactScope): Promise<MonthBudget[]> {
    const rows = await rawRows<{
      property_id: string;
      month: string;
      currency: string;
      minor: number;
    }>(
      this.tx,
      sql`select b.property_id, to_char(b.month, 'YYYY-MM') as month, p.currency,
                 round(b.room_revenue_minor::numeric * (least(m.next, ${f.to}::date) - greatest(b.month, ${f.from}::date)) / (m.next - b.month))::bigint as minor
          from budget b join property p on p.id = b.property_id and p.archived_at is null
          cross join lateral (select (b.month + interval '1 month')::date as next) m
          where b.org_id = ${this.orgId} and b.month < ${f.to}::date and m.next > ${f.from}::date ${this.of("b", f)} order by b.month, b.property_id`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      month: r.month,
      currency: r.currency,
      roomRevenueMinor: num(r.minor),
    }));
  }

  /** What every channel brought in [from, to), per currency: two currencies are two lines. */
  async channels(f: { from: string; to: string } & FactScope): Promise<ChannelSum[]> {
    const rows = await rawRows<{
      channel: string;
      currency: string;
      reservations: number;
      nights: number;
      revenue: number;
      commission: number;
      withheld: number;
      estimated: boolean;
      reported: boolean;
    }>(
      this.tx,
      sql`select k.channel, k.currency, count(distinct k.booking_id)::int as reservations, sum(k.rooms)::int as nights, sum(k.room_revenue_minor)::bigint as revenue,
                 sum(k.commission_minor)::bigint as commission, sum(k.withheld_tax_minor)::bigint as withheld,
                 bool_or(k.commission_estimated) as estimated, bool_or(k.commission_minor > 0 and not k.commission_estimated) as reported
          from fact_room_night k where k.org_id = ${this.orgId} and k.status = 'confirmed' and k.date >= ${f.from} and k.date < ${f.to} ${this.of("k", f)}
          ${f.currency ? sql`and k.currency = ${f.currency}` : sql``} group by 1, 2 order by nights desc, 1, 2`,
    );
    return rows.map((r) => ({
      channel: r.channel,
      currency: r.currency,
      reservations: num(r.reservations),
      nights: num(r.nights),
      revenueMinor: num(r.revenue),
      commissionMinor: num(r.commission),
      withheldTaxMinor: num(r.withheld),
      commissionEstimated: r.estimated,
      commissionReported: r.reported,
    }));
  }

  /** The median number of days between booking and arrival of what was booked in [from, to). */
  async medianLeadDays(f: { from: string; to: string } & FactScope): Promise<number | null> {
    const [r] = await rawRows<{ days: number | null }>(
      this.tx,
      sql`select percentile_cont(0.5) within group (order by k.lead_days) as days from fact_booking k
          where k.org_id = ${this.orgId} and k.booked_date >= ${f.from} and k.booked_date < ${f.to} and k.status <> 'cancelled' ${this.of("k", f)}`,
    );
    return r?.days === null || r?.days === undefined ? null : num(r.days);
  }

  async bookingsCount(
    f: { from: string; to: string } & FactScope,
  ): Promise<{ bookings: number; nights: number }> {
    const [r] = await rawRows<{ bookings: number; nights: number }>(
      this.tx,
      sql`select count(*)::int as bookings, coalesce(sum(k.nights), 0)::int as nights from fact_booking k
          where k.org_id = ${this.orgId} and k.status = 'confirmed' and k.arrival_date >= ${f.from} and k.arrival_date < ${f.to} ${this.of("k", f)}`,
    );
    return { bookings: num(r?.bookings), nights: num(r?.nights) };
  }

  /** The currencies the listings are in, the one of most listings first. */
  async currencies(propertyIds: string[] | null = null): Promise<string[]> {
    const rows = await rawRows<{ currency: string }>(
      this.tx,
      sql`select currency from property where org_id = ${this.orgId} and ${propertyIds ? sql`id = any(${uuids(propertyIds)})` : sql`archived_at is null`} group by 1 order by count(*) desc, 1`,
    );
    return rows.map((r) => r.currency);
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
          sold as (select d.date, sum(coalesce(w.rooms, 1)) as rooms, sum(d.amount_minor) filter (where b.currency = p.currency) as revenue
            from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id
            join property p on p.id = d.property_id left join whole w on w.id = d.room_type_id
            where d.property_id = ${propertyId} and b.status <> 'cancelled' and b.mapping_state = 'mapped' and d.status = 'confirmed' and d.date >= ${from.toString()} and d.date < ${to} group by 1)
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

  /**
   * What was booked for the nights of [from, to) as it stood on the morning of another day, by month
   * and currency, of the listings that were here then. It comes from the count of that night, or of
   * one up to `slack` days before because a night without a count happens; and for a listing without
   * one from the days its reservations were made and cancelled. That misses only a stay that was
   * moved since, and nobody has to wait a year for it: a reservation says when it was made, also one
   * that came along from a channel.
   */
  private async stoodOn(
    on: LocalDate,
    slack: number,
    f: { from: string; to: string } & FactScope,
  ): Promise<{ listings: string[]; months: Map<string, Booked> }> {
    if (f.from >= f.to) return { listings: [], months: new Map() };
    const day = on.toString();
    const rows = await rawRows<{
      property_id: string;
      month: string;
      currency: string;
      nights: number;
      revenue: number;
    }>(
      this.tx,
      sql`with here as (
        select * from (
          select a.property_id, a.currency, (select max(x.snapshot_date) from otb_snapshot x
                   where x.property_id = a.property_id and x.stay_date = ${day} and x.snapshot_date <= ${day} and x.snapshot_date >= ${on.minusDays(slack).toString()}) as counted,
                 exists (select 1 from agg_daily_kpi k where k.property_id = a.property_id and k.date = ${day}) as sold
            from (select id as property_id, currency from property where org_id = ${this.orgId}) a where true ${this.of("a", f)}) x
          where counted is not null or sold),
      day as (select generate_series(${f.from}::date, ${f.to}::date - 1, interval '1 day')::date as date),
      -- worked out once for everybody and only when somebody needs it
      stood as materialized (
        select n.property_id, n.currency, to_char(n.date, 'YYYY-MM') as month, sum(n.rooms) as nights, sum(n.room_revenue_minor) as revenue
          from fact_room_night n join fact_booking b on b.booking_id = n.booking_id
          where (select bool_or(counted is null) from here) and n.org_id = ${this.orgId} and n.date >= ${f.from} and n.date < ${f.to}
            and b.booked_date < ${day} and (b.status <> 'cancelled' or b.cancelled_date >= ${day}) group by 1, 2, 3),
      booked as (
        select h.property_id, to_char(d.date, 'YYYY-MM') as month, sum(x.sold) as nights, sum(x.revenue) as revenue
          from here h cross join day d cross join lateral (
            select x.rooms_sold as sold, x.room_revenue_minor as revenue from otb_snapshot x
            where x.property_id = h.property_id and x.stay_date = d.date and x.snapshot_date = h.counted offset 0) x
          where h.counted is not null group by 1, 2
        union all
        select h.property_id, s.month, sum(s.nights), sum(s.revenue) filter (where s.currency = h.currency)
          from here h join stood s on s.property_id = h.property_id where h.counted is null group by 1, 2)
      select h.property_id, h.currency, m.month, coalesce(b.nights, 0)::bigint as nights, coalesce(b.revenue, 0)::bigint as revenue
        from here h cross join (select distinct to_char(date, 'YYYY-MM') as month from day) m left join booked b on b.property_id = h.property_id and b.month = m.month`,
    );
    const months = new Map<string, Booked>();
    for (const r of rows) {
      const at = `${r.month} ${r.currency}`;
      const sum = months.get(at) ?? NOTHING;
      months.set(at, {
        nights: sum.nights + num(r.nights),
        revenueMinor: sum.revenueMinor + num(r.revenue),
      });
    }
    return { listings: [...new Set(rows.map((r) => r.property_id))], months };
  }

  /**
   * What is booked per month and currency, next to how it stood a week ago and on the same day a
   * year ago (spec 11 §11.1, pickup and pace). Nights that were over a year ago count as they ended.
   * Last year is there only for a month in which every day had a listing here.
   */
  async booked(
    f: { from: string; to: string; today: string } & FactScope,
  ): Promise<Array<{ month: string; currency: string } & OnTheBooks>> {
    const { from, to, today, ...scope } = f;
    const by = (rows: readonly FactSum[]) =>
      new Map(
        rows.map((r) => [
          `${r.key} ${r.currency}`,
          { nights: r.roomsSold, revenueMinor: r.roomRevenueMinor },
        ]),
      );
    const weekAgo = LocalDate.parse(today).minusDays(7);
    const week = { from: from > weekAgo.toString() ? from : weekAgo.toString(), to };
    const stood = await this.stoodOn(weekAgo, 3, { ...week, ...scope });
    // a listing that joined since had nothing to lose or gain: it stays out of both sides
    const since =
      stood.listings.length > 0
        ? by(await this.facts({ ...week, by: "month", ...scope, propertyIds: stood.listings }))
        : new Map<string, Booked>();

    const then = yearBefore(DateRange.parse(from, to));
    const [first, end, morning] = [
      then.start.toString(),
      then.end.toString(),
      LocalDate.parse(today).yearBefore().toString(),
    ];
    const middle = morning < first ? first : morning > end ? end : morning;
    const lastYear = await this.facts({ from: first, to: end, by: "month", ...scope });
    const over =
      middle > first
        ? by(await this.facts({ from: first, to: middle, by: "month", ...scope }))
        : new Map<string, Booked>();
    const ahead = await this.stoodOn(LocalDate.parse(today).yearBefore(), 6, {
      from: middle,
      to: end,
      ...scope,
    });
    const aheadIn = nightsByMonth(DateRange.parse(middle, end));
    const yearAgo = new Map(
      lastYear.flatMap((m) => {
        const at = `${m.key} ${m.currency}`;
        const known = m.whole && (!aheadIn.has(m.key) || ahead.months.has(at));
        const [a, b] = [over.get(at) ?? NOTHING, ahead.months.get(at) ?? NOTHING];
        return known
          ? [[at, { nights: a.nights + b.nights, revenueMinor: a.revenueMinor + b.revenueMinor }]]
          : [];
      }),
    );

    const now = by(await this.facts({ from, to, by: "month", ...scope }));
    const yearOn = (at: string) => `${String(Number(at.slice(0, 4)) + 1)}${at.slice(4)}`;
    const earlier = new Map([...yearAgo].map(([at, b]) => [yearOn(at), b]));
    return [...new Set([...now.keys(), ...earlier.keys()])].sort(byText).map((at) => {
      const [month = "", currency = ""] = at.split(" ");
      const was = stood.months.get(at);
      const is = since.get(at) ?? NOTHING;
      return {
        month,
        currency,
        ...(now.get(at) ?? NOTHING),
        weekAgo: was ? { ...was, nightsNow: is.nights, revenueNowMinor: is.revenueMinor } : null,
        yearAgo: earlier.get(at) ?? null,
      };
    });
  }

  // ---- today (realtime deltas off operational tables) -----------------------------------------

  /** The day in numbers. Money is per currency: two currencies are never added. */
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
    /** Tonight's room revenue, and the same night's a week ago. */
    revenue: Array<{ currency: string; todayMinor: number; lastWeekMinor: number }>;
  }> {
    const scope = propertyIds ? sql`and b.property_id = any(${uuids(propertyIds)})` : sql``;
    const [c] = await rawRows<{ arrivals: number; departures: number; in_house: number }>(
      this.tx,
      sql`select count(*) filter (where b.arrival_date = ${today})::int as arrivals,
                 count(*) filter (where b.departure_date = ${today})::int as departures,
                 count(*) filter (where b.arrival_date <= ${today} and b.departure_date > ${today})::int as in_house
          from booking b where b.org_id = ${this.orgId} and b.status <> 'cancelled' and not ${nobodyCameSql()} ${scope}`,
    );
    const nights = await rawRows<{
      currency: string;
      today: number;
      last_week: number;
      sold: number;
    }>(
      this.tx,
      sql`with ${WHOLES} select b.currency, coalesce(sum(d.amount_minor) filter (where d.date = ${today}), 0) as today,
                 coalesce(sum(d.amount_minor) filter (where d.date <> ${today}), 0) as last_week,
                 coalesce(sum(coalesce(w.rooms, 1)) filter (where d.date = ${today}), 0)::int as sold
          from booking_room_day d join booking_room br on br.id = d.booking_room_id join booking b on b.id = br.booking_id left join whole w on w.id = d.room_type_id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and d.status = 'confirmed' and d.date in (${today}, ${today}::date - 7) ${scope}
          group by b.currency order by 2 desc, 3 desc, 1`,
    );
    const [inv] = await rawRows<{ available: number }>(
      this.tx,
      sql`with ${roomsPerNight({
        where: sql`p.org_id = ${this.orgId} and p.archived_at is null ${propertyIds ? sql`and p.id = any(${uuids(propertyIds)})` : sql``}`,
        from: today,
        to: today,
        closed: "repairs",
      })} select coalesce(sum(available), 0)::int as available from rooms`,
    );
    const sold = nights.reduce((n, r) => n + num(r.sold), 0);
    const available = num(inv?.available);
    return {
      arrivals: num(c?.arrivals),
      departures: num(c?.departures),
      inHouse: num(c?.in_house),
      roomsAvailable: available,
      roomsSoldTonight: sold,
      occupancyTonightBps: available > 0 ? Math.round((sold * 10_000) / available) : null,
      revenue: nights.map((r) => ({
        currency: r.currency,
        todayMinor: num(r.today),
        lastWeekMinor: num(r.last_week),
      })),
    };
  }

  /**
   * What Today writes under each number and row (design canvas, November 2026): how many arrivals
   * have their check-in form done, same-day changeovers, when a channel last accepted a push, the
   * first item behind each "Needs you" count so the row can say which booking, owner or property
   * it means, and what is still open for everybody who comes or goes today.
   */
  async todayDetails(today: string, propertyIds?: string[] | null): Promise<TodayDetails> {
    const pscope = (col: string) =>
      propertyIds ? sql`and ${sql.raw(col)} = any(${uuids(propertyIds)})` : sql``;
    const [c] = await rawRows<{
      forms_done: number;
      changeovers: number;
      any_channel: boolean;
      last_sync: string | null;
      oldest_breaching: string | null;
      changeover_no_cleaner: number;
      failed_payouts: number;
      statements_to_review: number;
      any_booking: boolean;
    }>(
      this.tx,
      sql`select
        (select count(*) from booking b join pre_checkin pc on pc.booking_id = b.id where b.org_id = ${this.orgId} and b.status <> 'cancelled' and not ${nobodyCameSql()} and b.arrival_date = ${today} and pc.completed_at is not null ${pscope("b.property_id")})::int as forms_done,
        (select count(*) from turnover_task t where t.org_id = ${this.orgId} and t.date = ${today} and t.is_same_day and t.cancelled_at is null ${pscope("t.property_id")})::int as changeovers,
        exists (select 1 from channel_connection where org_id = ${this.orgId} and archived_at is null and adapter_code <> 'direct') as any_channel,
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
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.kind <> 'single_unit' and br.assigned_unit_id is null and ${comesSql()}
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
    const stays = await rawRows<{
      booking_id: string;
      form_done: boolean;
      arrival_time: string | null;
      code_sent: boolean;
      cleaning: string | null;
      who: string | null;
      until: string | null;
      same_day: boolean | null;
    }>(
      this.tx,
      sql`select b.id as booking_id, (pc.completed_at is not null) as form_done, ${ARRIVAL_HOUR} as arrival_time,
                 exists (select 1 from access_credential ac where ac.booking_id = b.id and ac.revoked_at is null and ac.delivery_state = 'delivered') as code_sent,
                 t.state as cleaning, coalesce(u.name, cr.name) as who, t.window_to as until, t.is_same_day as same_day
          from booking b left join pre_checkin pc on pc.booking_id = b.id
            left join lateral (select tt.state, tt.window_to, tt.is_same_day, tt.assignee_id, tt.crew_id from turnover_task tt
              where tt.org_id = b.org_id and tt.departing_booking_id = b.id and tt.date = ${today} and tt.cancelled_at is null
              order by tt.is_same_day desc, tt.window_to limit 1) t on true
            left join "user" u on u.id = t.assignee_id left join crew cr on cr.id = t.crew_id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and not ${nobodyCameSql()} and (b.arrival_date = ${today} or b.departure_date = ${today}) ${pscope("b.property_id")}`,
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
      anyChannel: Boolean(c?.any_channel),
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
      stays: new Map(
        stays.map((x) => [
          x.booking_id,
          {
            formDone: Boolean(x.form_done),
            arrivalTime: x.arrival_time,
            codeSent: Boolean(x.code_sent),
            cleaning: x.cleaning
              ? {
                  state: x.cleaning,
                  who: x.who,
                  until: x.until ?? "",
                  sameDay: Boolean(x.same_day),
                }
              : null,
          },
        ]),
      ),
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
        (select count(*) from booking b join booking_room br on br.booking_id = b.id join property p on p.id = b.property_id where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.kind <> 'single_unit' and br.assigned_unit_id is null and ${comesSql()} and b.arrival_date >= ${today} and b.arrival_date < ${today}::date + 7)::int as unassigned_arrivals,
        (select count(*) from message_thread where org_id = ${this.orgId} and state = 'open' and first_response_due_at < now() and (last_outbound_at is null or last_outbound_at < last_inbound_at))::int as breaching_messages,
        (select count(*) from booking_revision where org_id = ${this.orgId} and acked_at is null and received_at < now() - interval '15 minutes')::int as unacked_revisions,
        (select count(*) from alert where org_id = ${this.orgId} and state = 'open')::int as open_alerts,
        (select count(*) from payment_instrument pi where pi.org_id = ${this.orgId} and ${CARD_RUNS_OUT})::int as expiring_cards,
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
  ): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      date: string;
      occupancyBps: number | null;
      daysOut: number;
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      title: string;
      date: string;
      bps: number | null;
      days_out: number;
    }>(
      this.tx,
      sql`select k.property_id, p.title, k.date::text, case when k.rooms_available > 0 then round(k.rooms_sold::numeric * 10000 / k.rooms_available)::int else null end as bps, (k.date - ${today}::date) as days_out
          from agg_daily_kpi k join property p on p.id = k.property_id where k.org_id = ${this.orgId} and k.date >= ${today} and k.date < ${today}::date + ${days}::int and p.state = 'live'`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.title,
      date: r.date,
      occupancyBps: r.bps === null ? null : num(r.bps),
      daysOut: num(r.days_out),
    }));
  }

  /** The rhythm of every working connection: its bookings of the last year, first and last. */
  async channelSilence(): Promise<
    Array<{
      connectionId: string;
      propertyId: string;
      propertyTitle: string;
      channel: string;
      bookings: number;
      firstBookingAt: string | null;
      lastBookingAt: string | null;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select c.id as "connectionId", c.property_id as "propertyId", p.title as "propertyTitle", c.adapter_code as channel,
            count(b.id)::int as bookings, min(b.created_at)::text as "firstBookingAt", max(b.created_at)::text as "lastBookingAt"
          from channel_connection c join property p on p.id = c.property_id
            left join booking b on b.property_id = c.property_id and b.created_at > now() - interval '1 year'
              and (b.channel_connection_id = c.id or lower(b.ota_name) like '%' || lower(split_part(c.adapter_code, '_', 1)) || '%')
          where c.org_id = ${this.orgId} and c.state = 'active' and c.archived_at is null group by c.id, p.title`,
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
    }));
  }

  async syncHealthByProperty(): Promise<
    Array<{
      propertyId: string;
      propertyTitle: string;
      failed: number;
      conflicted: number;
      pending: number;
    }>
  > {
    const rows = await rawRows<{
      id: string;
      title: string;
      failed: number;
      conflicted: number;
      pending: number;
    }>(
      this.tx,
      sql`select p.id, p.title,
             (select count(*) from rate_day r where r.property_id = p.id and r.sync_state = 'failed')::int + (select count(*) from availability_day a where a.property_id = p.id and a.sync_state = 'failed')::int as failed,
             (select count(*) from rate_day r where r.property_id = p.id and r.sync_state = 'conflicted')::int + (select count(*) from availability_day a where a.property_id = p.id and a.sync_state = 'conflicted')::int as conflicted,
             (select count(*) from rate_day r where r.property_id = p.id and r.sync_state = 'pending')::int + (select count(*) from availability_day a where a.property_id = p.id and a.sync_state = 'pending')::int as pending
          from property p where p.org_id = ${this.orgId} and p.state = 'live' and p.archived_at is null`,
    );
    return rows.map((r) => ({
      propertyId: r.id,
      propertyTitle: r.title,
      failed: num(r.failed),
      conflicted: num(r.conflicted),
      pending: num(r.pending),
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
    }>
  > {
    const rows = await rawRows<{
      property_id: string;
      title: string;
      recent: number | null;
      baseline: number | null;
    }>(
      this.tx,
      sql`select r.property_id, p.title, avg(r.rating) filter (where r.inserted_at >= ${today}::date - 30) as recent, avg(r.rating) filter (where r.inserted_at < ${today}::date - 30) as baseline
          from review r join property p on p.id = r.property_id where r.org_id = ${this.orgId} group by r.property_id, p.title`,
    );
    return rows.map((r) => ({
      propertyId: r.property_id,
      propertyTitle: r.title,
      recentAvg: r.recent === null ? null : Number(r.recent),
      baselineAvg: r.baseline === null ? null : Number(r.baseline),
    }));
  }

  /** Statement-to-report reconciliation input (spec 11 §11.3): billed nights net of later restatements vs the report's confirmed revenue. */
  async statementReconciliation(): Promise<
    Array<{
      statementId: string;
      propertyId: string;
      propertyTitle: string;
      period: string;
      statementMinor: number;
      reportMinor: number;
      currency: string;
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
             coalesce((select sum(f.room_revenue_minor) from fact_room_night f where f.property_id = st.property_id and f.status = 'confirmed' and f.date >= st.period_from and f.date < st.period_to), 0) as report
          from owner_statement st join property p on p.id = st.property_id
          join owner_agreement a on a.agreement_key = st.agreement_key and a.version = 1
          where st.org_id = ${this.orgId} and st.state in ('sent', 'paid') and a.unit_ids is null`,
    );
    return rows.map((r) => ({
      statementId: r.id,
      propertyId: r.property_id,
      propertyTitle: r.title,
      period: r.period_from.slice(0, 7),
      statementMinor: num(r.billed) + num(r.restated),
      reportMinor: num(r.report),
      currency: r.currency,
    }));
  }

  // ---- alerts -------------------------------------------------------------------------------------------

  /**
   * One live alert per condition (ALRT-1): what is raised already only gets today's numbers. One
   * that was over and is back the same day opens again, unless a person had already dealt with it.
   */
  async raise(candidates: readonly AlertCandidate[], today: string): Promise<number> {
    let raised = 0;
    for (const c of candidates) {
      const [open] = await rawRows<{ id: string }>(
        this.tx,
        sql`select id from alert where org_id = ${this.orgId} and type = ${c.type} and key = ${c.key} and state in ('open', 'acknowledged') limit 1`,
      );
      const said = {
        severity: c.severity,
        title: c.title,
        detail: c.detail,
        link: c.link,
        facts: c.facts,
      };
      if (open) {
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
    }
    return raised;
  }

  /** The alerts of these types that are not over, by key: whether somebody has looked at one yet. */
  async standing(
    types: readonly AlertType[],
    propertyId?: string,
  ): Promise<Map<string, { id: string; seen: boolean; facts: AlertFacts }>> {
    const rows = await rawRows<{ id: string; key: string; seen: boolean; facts: AlertFacts }>(
      this.tx,
      sql`select id, key, state = 'acknowledged' as seen, facts from alert where org_id = ${this.orgId} and state in ('open', 'acknowledged')
        ${ofProperty(propertyId)}
        and type in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`,
    );
    return new Map(rows.map((r) => [r.key, { id: r.id, seen: r.seen, facts: r.facts }]));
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

  /** The alerts of these types that a person has closed, by key: they have decided. */
  async closedByPerson(types: readonly AlertType[]): Promise<Set<string>> {
    const rows = await rawRows<{ key: string }>(
      this.tx,
      sql`select distinct key from alert where org_id = ${this.orgId} and state in ('actioned', 'resolved') and acknowledged_by is not null
        and type in (${sql.join(
          types.map((t) => sql`${t}`),
          sql`, `,
        )})`,
    );
    return new Set(rows.map((r) => r.key));
  }

  async alerts(state: string | null = null, limit = 100): Promise<AlertRow[]> {
    const rows = await rawRows<{
      id: string;
      property_id: string | null;
      property_title: string | null;
      type: string;
      key: string;
      severity: string;
      title: string;
      detail: string;
      link: string;
      facts: AlertFacts;
      state: string;
      raised_on: string;
      created_at: string;
    }>(
      this.tx,
      sql`select a.id, a.property_id, p.title as property_title, a.type, a.key, a.severity, a.title, a.detail, a.link, a.facts, a.state, a.raised_on::text, a.created_at::text
        from alert a left join property p on p.id = a.property_id where a.org_id = ${this.orgId} ${state ? sql`and a.state = ${state}` : sql``}
        order by case a.severity when 'critical' then 0 when 'warning' then 1 else 2 end, a.created_at desc, p.title, a.key limit ${limit}`,
    );
    return rows.map((r) => ({
      id: r.id,
      propertyId: r.property_id,
      propertyTitle: r.property_title,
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

  async alertStats(days = 90): Promise<Array<{ type: string; raised: number; actioned: number }>> {
    const rows = await rawRows<{ type: string; raised: number; actioned: number }>(
      this.tx,
      sql`select type, count(*)::int as raised, count(*) filter (where state = 'actioned')::int as actioned from alert where org_id = ${this.orgId} and created_at > now() - (${days}::text || ' days')::interval group by type`,
    );
    return rows.map((r) => ({ type: r.type, raised: num(r.raised), actioned: num(r.actioned) }));
  }

  // ---- budgets and schedules ------------------------------------------------------------------------

  /** The budgets of one listing, a month at a time; null takes one away. */
  async saveBudgets(
    propertyId: string,
    months: ReadonlyArray<{ month: string; roomRevenueMinor: number | null }>,
    createdBy: string,
  ): Promise<void> {
    for (const { month, roomRevenueMinor } of months) {
      const first = `${month}-01`;
      if (roomRevenueMinor === null)
        await this.tx
          .delete(s.budget)
          .where(
            and(
              eq(s.budget.orgId, this.orgId),
              eq(s.budget.propertyId, propertyId),
              eq(s.budget.month, first),
            ),
          );
      else
        await this.tx
          .insert(s.budget)
          .values({
            id: Id.next(),
            orgId: this.orgId,
            propertyId,
            month: first,
            roomRevenueMinor,
            createdBy,
          })
          .onConflictDoUpdate({
            target: [s.budget.propertyId, s.budget.month],
            set: { roomRevenueMinor, createdBy },
          });
    }
  }

  async schedules(): Promise<ReportScheduleRow[]> {
    return this.tx
      .select()
      .from(s.reportSchedule)
      .where(eq(s.reportSchedule.orgId, this.orgId))
      .orderBy(s.reportSchedule.createdAt);
  }

  async saveSchedule(x: {
    reportKey: ReportKey;
    /** Only what somebody called it; without it the report's own name stands, in every language. */
    name: string;
    filters: { propertyId?: string };
    recipients: string[];
    cadence: Cadence;
    format: "csv" | "xlsx" | "pdf";
    language: ReportLanguage;
    createdBy: string;
    createdAt: string;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.reportSchedule).values({ id, orgId: this.orgId, ...x });
    return id;
  }

  /** Whoever starts a stopped schedule again answers for it from now on. */
  async resumeSchedule(id: string, by: string): Promise<void> {
    await this.tx
      .update(s.reportSchedule)
      .set({ enabled: true, createdBy: by })
      .where(and(eq(s.reportSchedule.id, id), eq(s.reportSchedule.orgId, this.orgId)));
  }

  /** It says more than whoever set it up may see now: it waits until somebody who may starts it. */
  async stopSchedule(id: string): Promise<void> {
    await this.tx
      .update(s.reportSchedule)
      .set({ enabled: false })
      .where(and(eq(s.reportSchedule.id, id), eq(s.reportSchedule.orgId, this.orgId)));
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.tx
      .delete(s.reportSchedule)
      .where(and(eq(s.reportSchedule.id, id), eq(s.reportSchedule.orgId, this.orgId)));
  }

  async markScheduleSent(id: string, at: string): Promise<void> {
    await this.tx
      .update(s.reportSchedule)
      .set({ lastSentAt: at })
      .where(and(eq(s.reportSchedule.id, id), eq(s.reportSchedule.orgId, this.orgId)));
  }
}
