import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  byText,
  DateRange,
  Id,
  LocalDate,
  nightsByMonth,
  yearBefore,
  type AccountLanguage,
  type DailyFact,
  type OnTheBooks,
  type ChannelRow,
  type AlertCandidate,
  type AlertParams,
  type AlertType,
  type Cadence,
  type NearNight,
  type ReportKey,
} from "@pms/core";
import * as s from "../schema/index.js";
import { CANCELLED_AT, dayThere } from "../moments.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { comesSql, nobodyCameSql } from "./absent.js";
import { BOOKED_AT } from "./booked-at.js";
import { letters, providerCodeSql, usualCommissionSql } from "./channel-name.js";
import { roomsPerNight, WHOLES } from "./inventory.js";
import { askNews } from "./outbox.js";

const num = (v: unknown): number => Number(v ?? 0);

/** The alerts of one listing, or of all of them. */
const ofProperty = (propertyId?: string): SQL =>
  propertyId ? sql`and property_id = ${propertyId}` : sql``;

/** Nobody should have to open the alerts page to learn of these: they are told the moment they are raised. */
const TOLD_WHEN_RAISED: ReadonlySet<AlertType> = new Set([
  "double_booking",
  "booked_while_closed",
  "booking_not_taken",
  "calendar_unreadable",
  "refund_refused",
  "barred_guest_booked",
]);

/** Nights that are booked, and what they bring. */
interface Booked {
  nights: number;
  revenueMinor: number;
}
const NOTHING: Booked = { nights: 0, revenueMinor: 0 };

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

/** Listing `property p` belongs to these days: it is here, or it has figures of them from before it was archived. */
const thereIn = (from: string, to: string): SQL =>
  sql`(p.archived_at is null or exists (select 1 from agg_daily_kpi k where k.property_id = p.id and k.date >= ${from} and k.date < ${to}))`;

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

/** What a day of a place is made of. */
const DAY = [
  "available",
  "sold",
  "revenue",
  "commission",
  "withheld",
  "direct",
  "extra",
  "booked",
  "gone",
  "came",
  "absent",
] as const;

/** What the rows `from` add to the day and place `at`. */
const adds = (at: SQL, what: Partial<Record<(typeof DAY)[number], SQL>>, from: SQL): SQL =>
  sql`select ${at}, ${sql.join(
    DAY.map((c) => what[c] ?? sql`0`),
    sql`, `,
  )} ${from}`;

/** An amount of the night `f`, where it is in the currency of the place `p`. */
const inOwn = (amount: SQL): SQL =>
  sql`case when f.currency = p.currency then ${amount} else 0 end`;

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
    const slept = (columns: SQL): SQL =>
      sql`select ${columns} from booking_room_day d join booking_room br on br.id = d.booking_room_id
          where d.org_id = ${this.orgId} and d.date >= ${from} and d.date <= ${to} ${only(sql`d.property_id`)}`;
    // a guest who was moved here takes the nights along, so they go as well where they were
    const nightsHere = propertyIds
      ? sql`and (property_id = any(${uuids(propertyIds)}) or (booking_id, date) in (${slept(sql`br.booking_id, d.date`)}))`
      : sql``;
    await this.tx.execute(
      sql`delete from fact_room_night where org_id = ${this.orgId} and date >= ${from} and date <= ${to} ${nightsHere}`,
    );
    const nights = await this.tx.execute(sql`
      insert into fact_room_night (org_id, property_id, booking_id, date, room_type_id, rooms, channel, status, room_revenue_minor, commission_minor, commission_estimated, withheld_tax_minor, lead_days, is_direct, currency)
      with ${WHOLES},
        -- the stays with a night here in these days, read once each; the rest is looked up from them
        stays as materialized (
          select b.id, b.org_id, b.status, b.currency, b.total_amount_minor as total, c.channel, b.arrival_date - c.booked_on as lead,
            -- a channel that says nothing sends a zero
            nullif(b.ota_commission_minor, 0) as commission,
            round(b.total_amount_minor * ${usualCommissionSql(sql`c.channel`, sql`c.booked_on`)} / 10000.0) as usual,
            coalesce((select sum((t->>'amount')::numeric) from booking_revision r, jsonb_array_elements(coalesce(r.normalised->'taxes', '[]'::jsonb)) t
              where r.booking_id = b.id and r.channex_revision_id = b.last_revision_id::text and (t->>'withheldByOta')::boolean and (t->>'isInclusive')::boolean), 0) as withheld
          from (${slept(sql`distinct br.booking_id as id`)}) here
          cross join lateral (select * from booking where id = here.id and mapping_state = 'mapped' offset 0) b
          join property p on p.id = b.property_id
          cross join lateral (select ${providerCodeSql(sql`b.ota_name`)} as channel, ${dayThere(BOOKED_AT)} as booked_on offset 0) c),
        -- room by room, and the property the night was slept in: a guest may have been moved since
        slept as (
          select s.*, d.date, d.property_id, d.room_type_id, coalesce(w.rooms, 1) as rooms, d.amount_minor as amount,
            case when ss.state = 'no_show' then 'no_show' when s.status = 'cancelled' then 'cancelled' else d.status end as had
          from stays s
          join booking_room br on br.booking_id = s.id
          join booking_room_day d on d.booking_room_id = br.id
          left join stay_state ss on ss.booking_room_id = br.id
          left join whole w on w.id = d.room_type_id
          where d.date >= ${from} and d.date <= ${to} ${only(sql`d.property_id`)}),
        -- the rooms somebody has are what counts; a night nobody has keeps what it would have been
        nights as (
          select id, date, min(property_id::text)::uuid as property_id, min(room_type_id::text)::uuid as room_type_id,
            coalesce(sum(rooms) filter (where had = 'confirmed'), sum(rooms) filter (where had = 'no_show'), sum(rooms))::int as rooms,
            coalesce(sum(amount) filter (where had = 'confirmed'), sum(amount) filter (where had = 'no_show'), sum(amount)) as revenue,
            case when bool_or(had = 'confirmed') then 'confirmed' when bool_or(had = 'no_show') then 'no_show' else 'cancelled' end as status,
            org_id, currency, total, channel, lead, commission, usual, withheld
          from slept group by id, date, org_id, currency, total, channel, lead, commission, usual, withheld)
      select n.org_id, n.property_id, n.id, n.date, n.room_type_id, n.rooms, n.channel, n.status, n.revenue,
             case when n.total > 0 then round(n.revenue * coalesce(n.commission, n.usual) / n.total) else 0 end,
             (n.commission is null and n.usual > 0),
             case when n.withheld > 0 then coalesce(round(n.revenue * n.withheld / nullif((
               select sum(all_nights.amount_minor) from booking_room wr join booking_room_day all_nights on all_nights.booking_room_id = wr.id where wr.booking_id = n.id), 0)), 0) else 0 end,
             n.lead, n.channel = 'direct', n.currency
      from nights n`);
    await this.tx.execute(
      sql`delete from fact_booking where org_id = ${this.orgId} and booking_id in (select id from booking where org_id = ${this.orgId} and departure_date > ${from} and arrival_date <= ${to} ${only(sql`property_id`)})`,
    );
    const bookings = await this.tx.execute(sql`
      insert into fact_booking (org_id, property_id, booking_id, channel, booked_date, arrival_date, departure_date, nights, status, total_minor, room_revenue_minor, commission_minor, lead_days, cancelled_date, currency)
      select b.org_id, b.property_id, b.id, c.channel, c.booked_on, b.arrival_date, b.departure_date, (b.departure_date - b.arrival_date), c.status, b.total_amount_minor,
             coalesce((select sum(d.amount_minor) from booking_room br join booking_room_day d on d.booking_room_id = br.id and d.date > b.arrival_date - 1000 and d.date < b.departure_date + 1000
               where br.booking_id = b.id and d.status = 'confirmed' and ${comesSql()}), 0),
             coalesce(b.ota_commission_minor, 0), b.arrival_date - c.booked_on,
             case when c.status = 'cancelled' then ${dayThere(CANCELLED_AT)} end, b.currency
      from booking b join property p on p.id = b.property_id
      cross join lateral (select ${providerCodeSql(sql`b.ota_name`)} as channel, ${dayThere(BOOKED_AT)} as booked_on,
        -- a channel that is told of a no-show cancels the booking: here it stays a no-show
        case when ${nobodyCameSql()} then 'no_show' when b.status = 'cancelled' then 'cancelled' else 'confirmed' end as status offset 0) c
      where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.departure_date > ${from} and b.arrival_date <= ${to} ${only(sql`b.property_id`)}`);
    await this.tx.execute(
      sql`delete from agg_daily_kpi where org_id = ${this.orgId} and date >= ${from} and date <= ${to} ${only(sql`property_id`)}`,
    );
    // one pass over each table, and what they say is added up per property and day. Joined, a database
    // that has not counted its tables yet (a new installation, or an organization that has just
    // arrived) goes through all of them again for every day: twenty seconds for ten places
    const days = await this.tx.execute(sql`
      insert into agg_daily_kpi (org_id, property_id, date, rooms_available, rooms_sold, room_revenue_minor, total_revenue_minor, commission_minor, withheld_tax_minor, bookings_created, cancellations, arrivals, no_shows, direct_nights, currency, computed_at)
      with ${roomsPerNight({
        where: sql`p.org_id = ${this.orgId} and (p.archived_at is null or p.archived_at >= ${from}::date) ${only(sql`p.id`)}`,
        from,
        to,
        closed: "repairs",
      })},
        place as materialized (
          select p.id, p.org_id, p.currency, ${dayThere(sql`p.archived_at`)} as ends, least(${dayThere(sql`p.created_at`)},
            (select min(b.arrival_date) from booking b where b.property_id = p.id and b.mapping_state = 'mapped' and b.status <> 'cancelled'),
            (select min(f.date) from fact_room_night f where f.property_id = p.id and f.status <> 'cancelled')) as begins
          from property p join asked on asked.id = p.id),
        day as materialized (
          select property_id, date, ${sql.join(
            DAY.map((c) => sql`sum(${sql.identifier(c)}) as ${sql.identifier(c)}`),
            sql`, `,
          )}
          from (${sql.join(
            [
              adds(sql`property_id, date`, { available: sql`available` }, sql`from rooms`),
              // a day is counted in the listing's own currency: a stay sold in another one adds its nights, not its amount
              adds(
                sql`f.property_id, f.date`,
                {
                  sold: sql`f.rooms`,
                  revenue: inOwn(sql`f.room_revenue_minor`),
                  commission: inOwn(sql`f.commission_minor`),
                  withheld: inOwn(sql`f.withheld_tax_minor`),
                  direct: sql`case when f.is_direct then f.rooms else 0 end`,
                },
                sql`from fact_room_night f join property p on p.id = f.property_id
                    where f.org_id = ${this.orgId} and f.date >= ${from} and f.date <= ${to} and f.status = 'confirmed' ${only(sql`f.property_id`)}`,
              ),
              // a tax is the town's or the state's money, never revenue
              adds(
                sql`fo.property_id, fl.date`,
                { extra: sql`fl.amount_minor` },
                sql`from folio_line fl join folio fo on fo.id = fl.folio_id join property p on p.id = fo.property_id
                    where fo.org_id = ${this.orgId} and fo.currency = p.currency and fl.date >= ${from} and fl.date <= ${to}
                      and fl.kind not in ('room', 'room_revenue', 'payment', 'deposit', 'tax', 'tourist_tax')
                      and coalesce(fl.posting_key, '') not like 'stay:%:no_show:%' ${only(sql`fo.property_id`)}`,
              ),
              // the nights of a guest who never came are not sold: what they bring is the fee, not the line that brings the bill down to it
              adds(
                sql`b.property_id, b.arrival_date`,
                { extra: sql`ss.no_show_fee_minor` },
                sql`from stay_state ss join booking b on b.id = ss.booking_id join property p on p.id = b.property_id
                    where b.org_id = ${this.orgId} and b.currency = p.currency and ss.state = 'no_show' and ss.no_show_fee_minor > 0
                      and b.arrival_date >= ${from} and b.arrival_date <= ${to} ${only(sql`b.property_id`)}`,
              ),
              adds(
                sql`property_id, booked_date`,
                { booked: sql`1` },
                sql`from fact_booking where org_id = ${this.orgId} and booked_date >= ${from} and booked_date <= ${to} ${only(sql`property_id`)}`,
              ),
              adds(
                sql`property_id, cancelled_date`,
                { gone: sql`1` },
                sql`from fact_booking where org_id = ${this.orgId} and cancelled_date >= ${from} and cancelled_date <= ${to} ${only(sql`property_id`)}`,
              ),
              adds(
                sql`property_id, arrival_date`,
                {
                  came: sql`case when status <> 'cancelled' then 1 else 0 end`,
                  absent: sql`case when status = 'no_show' then 1 else 0 end`,
                },
                sql`from fact_booking where org_id = ${this.orgId} and arrival_date >= ${from} and arrival_date <= ${to} ${only(sql`property_id`)}`,
              ),
            ],
            sql` union all `,
          )}) x (property_id, date, ${sql.join(
            DAY.map((c) => sql.identifier(c)),
            sql`, `,
          )}) group by 1, 2)
      select p.org_id, p.id, d.date, d.available, d.sold, d.revenue, d.revenue + d.extra, d.commission, d.withheld,
             d.booked, d.gone, d.came, d.absent, d.direct, p.currency, now()
      from day d join place p on p.id = d.property_id and d.date >= p.begins and (p.ends is null or d.date < p.ends)`);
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
          left join (select booking_id, max(updated_at) as at from stay_state where org_id = ${this.orgId} group by 1) noted on noted.booking_id = b.id
          left join (select property_id, min(date) as day from agg_daily_kpi where org_id = ${this.orgId} group by 1) begun on begun.property_id = b.property_id
          where b.org_id = ${this.orgId} and b.mapping_state = 'mapped' and b.arrival_date >= ${since}
            ${propertyIds ? sql`and b.property_id = any(${uuids(propertyIds)})` : sql``}
            and (f.booking_id is null or greatest(b.updated_at, noted.at) > k.computed_at - ${OVERLAP}
              or (b.status <> 'cancelled' and b.arrival_date < begun.day))`,
    );
    return r?.day ?? null;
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

  /** Every listing of [from, to) with its numbers and its budget: also one that was archived since. */
  async league(from: string, to: string, f: FactScope = {}): Promise<PropertyLeagueRow[]> {
    const props = await rawRows<{ id: string; title: string; currency: string }>(
      this.tx,
      sql`select p.id, p.title, p.currency from property p where p.org_id = ${this.orgId} and ${thereIn(from, to)}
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
   * a period that holds twelve days of one is compared with twelve days of its budget, and a listing
   * that was archived on the 13th is no longer meant to earn anything after it.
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
                 round(b.room_revenue_minor::numeric * (m.until - m.since) / (m.next - b.month))::bigint as minor
          from budget b join property p on p.id = b.property_id
          cross join lateral (select (b.month + interval '1 month')::date as next) x
          cross join lateral (select x.next, greatest(b.month, ${f.from}::date) as since, least(x.next, ${f.to}::date, ${dayThere(sql`p.archived_at`)}) as until) m
          where b.org_id = ${this.orgId} and b.month < ${f.to}::date and m.until > m.since ${this.of("b", f)} order by b.month, b.property_id`,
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

  /** The currencies the listings of [from, to) are in, the one of most listings first. */
  async currencies(f: {
    from: string;
    to: string;
    propertyIds?: string[] | null;
  }): Promise<string[]> {
    const rows = await rawRows<{ currency: string }>(
      this.tx,
      sql`select p.currency from property p where p.org_id = ${this.orgId} and ${f.propertyIds ? sql`p.id = any(${uuids(f.propertyIds)})` : thereIn(f.from, f.to)}
          group by 1 order by count(*) filter (where p.archived_at is null) desc, count(*) desc, 1`,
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
            where d.property_id = ${propertyId} and b.status <> 'cancelled' and b.mapping_state = 'mapped' and d.status = 'confirmed' and ${comesSql()}
              and d.date >= ${from.toString()} and d.date < ${to} group by 1)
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
    const onThatDay = LocalDate.parse(today).plusMonths(-12);
    const [first, end, morning] = [
      then.start.toString(),
      then.end.toString(),
      onThatDay.toString(),
    ];
    const middle = morning < first ? first : morning > end ? end : morning;
    const lastYear = await this.facts({ from: first, to: end, by: "month", ...scope });
    const over =
      middle > first
        ? by(await this.facts({ from: first, to: middle, by: "month", ...scope }))
        : new Map<string, Booked>();
    const ahead = await this.stoodOn(onThatDay, 6, { from: middle, to: end, ...scope });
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
              join booking_room br on br.booking_id = b.id and ${comesSql()}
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

  /** What somebody closed by hand, by key: they have decided, and are not asked the same again. */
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
    language: AccountLanguage;
    enabled?: boolean;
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
