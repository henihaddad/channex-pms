import { sql } from "drizzle-orm";
import {
  Id,
  type NightShare,
  type Opportunity,
  type OpportunityFacts,
  type OpportunityKind,
  type RestrictionValues,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { comesSql, nobodyCameSql } from "./absent.js";
import { BOOKED_AT } from "./booked-at.js";
import { BALANCE_DUE } from "./reservations.js";

/** A listing and its own today: every number here is counted from there. */
export interface ListingDay {
  id: string;
  today: string;
}

export interface FreeNightsPlan {
  id: string;
  propertyId: string;
  roomTypeId: string;
  floorMinor: number | null;
  ceilingMinor: number | null;
  /** Days from today, the values, and whether the price is somebody's decision already. */
  nights: Array<[day: number, values: RestrictionValues, settled: boolean]>;
}

export interface FreeNightsRoom {
  id: string;
  propertyId: string;
  title: string;
  /** Days from today and the rooms left. */
  left: Array<[day: number, available: number]>;
}

export interface WeekShare {
  weekend: NightShare;
  weekday: NightShare;
}

export interface ChannelRow {
  propertyId: string;
  id: string;
  channel: string;
  works: boolean;
}

/** One thing somebody did from the page, and what has come of it. */
export interface OpportunityRecord {
  id: string;
  propertyId: string;
  propertyTitle: string;
  roomTypeId: string | null;
  kind: OpportunityKind;
  nights: string[];
  facts: OpportunityFacts;
  amountMinor: number;
  currency: string;
  decision: "done" | "hidden";
  hiddenUntil: string | null;
  decidedAt: string;
  /** Taken back, here or with undo on the calendar. */
  undone: boolean;
  /** Of those nights, sold to somebody who booked afterwards, and for how much. */
  soldNights: number;
  soldMinor: number;
}

const json = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`;
/** The listings asked about, each with its own today. */
const days = (listings: readonly ListingDay[]) =>
  sql`jsonb_to_recordset(${json(listings.map((l) => ({ id: l.id, today: l.today })))}) as l(id uuid, today date)`;

/**
 * Nights that count as history: from the first night a listing sold or existed. Before that it
 * was not on sale, and an empty night says nothing.
 */
const started = sql`(select least(p.created_at::date, (select min(f.date) from fact_room_night f where f.property_id = p.id and f.status = 'confirmed')))`;
const isWeekend = (d: ReturnType<typeof sql>) => sql`extract(isodow from ${d}) in (5, 6)`;

/** What the opportunities are found in, and what people decided about them (spec 11 §11.8). */
export class DrizzleOpportunityRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- the calendar ahead ---------------------------------------------------------------------

  /** The base plans of the listings, one row each however long the calendar is. */
  async plans(listings: readonly ListingDay[], ahead: number): Promise<FreeNightsPlan[]> {
    if (listings.length === 0) return [];
    return rawRows<FreeNightsPlan>(
      this.tx,
      sql`select rp.id, rp.property_id as "propertyId", rp.room_type_id as "roomTypeId",
          coalesce(rp.floor_minor, i.floor_minor) as "floorMinor", coalesce(rp.ceiling_minor, i.ceiling_minor) as "ceilingMinor",
          json_agg(json_build_array(r.date - l.today, r.values,
            coalesce((r.rules->>'pinned')::boolean, false) or coalesce(r.rules->'base' ? 'rate', false)) order by r.date) as nights
        from ${days(listings)}
          join rate_plan rp on rp.property_id = l.id and rp.archived_at is null and rp.parent_rate_plan_id is null
          join room_type rt on rt.id = rp.room_type_id and rt.archived_at is null
          left join rate_import_settings i on i.property_id = l.id
          join rate_day r on r.rate_plan_id = rp.id and r.date >= l.today and r.date < l.today + ${ahead}::int
        group by rp.id, i.property_id order by rp.created_at, rp.id`,
    );
  }

  async rooms(listings: readonly ListingDay[], ahead: number): Promise<FreeNightsRoom[]> {
    if (listings.length === 0) return [];
    return rawRows<FreeNightsRoom>(
      this.tx,
      sql`select rt.id, rt.property_id as "propertyId", rt.title,
          json_agg(json_build_array(a.date - l.today, a.available) order by a.date) as left
        from ${days(listings)}
          join room_type rt on rt.property_id = l.id and rt.archived_at is null
          join availability_day a on a.room_type_id = rt.id and a.date >= l.today and a.date < l.today + ${ahead}::int
        group by rt.id order by rt.created_at, rt.id`,
    );
  }

  /** Nights with a private note: whoever closed them wrote why (`${ratePlanId}|${date}`). */
  async notedNights(listings: readonly ListingDay[]): Promise<Set<string>> {
    if (listings.length === 0) return new Set();
    const rows = await rawRows<{ key: string }>(
      this.tx,
      sql`select n.key from ${days(listings)} join property p on p.id = l.id
          cross join lateral jsonb_object_keys(coalesce(p.settings->'nightNotes', '{}'::jsonb)) as n(key)
        where split_part(n.key, '|', 2) >= l.today::text`,
    );
    return new Set(rows.map((r) => r.key));
  }

  // ---- what the past says -----------------------------------------------------------------------

  /** Nights sold by the days between booking and night, and nights that never sold. */
  async sales(
    today: string,
    back: number,
  ): Promise<{ soldByLead: Map<number, number>; unsold: number }> {
    const sold = await rawRows<{ lead: number; n: number }>(
      this.tx,
      sql`select greatest(f.date - b.booked_date, 0) as lead, count(*)::int as n
        from fact_room_night f join fact_booking b on b.booking_id = f.booking_id
        where f.org_id = ${this.orgId} and f.status = 'confirmed' and f.date >= ${today}::date - ${back}::int and f.date < ${today}
        group by 1`,
    );
    const [free] = await rawRows<{ n: number }>(
      this.tx,
      sql`select coalesce(sum(greatest(k.rooms_available - k.rooms_sold, 0)), 0)::int as n
        from agg_daily_kpi k join (select p.id, ${started} as since from property p where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live') p on p.id = k.property_id
        where k.org_id = ${this.orgId} and k.date >= greatest(p.since, ${today}::date - ${back}::int) and k.date < ${today}`,
    );
    return { soldByLead: new Map(sold.map((r) => [r.lead, r.n])), unsold: free?.n ?? 0 };
  }

  /** The middle length of bookings made in the last week before arrival; key null is everybody's. */
  async lateStays(
    today: string,
  ): Promise<Map<string | null, { nights: number; bookings: number }>> {
    const rows = await rawRows<{ id: string | null; nights: number; bookings: number }>(
      this.tx,
      sql`select property_id as id, percentile_disc(0.5) within group (order by nights)::int as nights, count(*)::int as bookings
        from fact_booking where org_id = ${this.orgId} and status = 'confirmed' and lead_days between 0 and 7
          and booked_date >= ${today}::date - 365 group by grouping sets ((property_id), ())`,
    );
    return new Map(rows.map((r) => [r.id, { nights: r.nights, bookings: r.bookings }]));
  }

  /**
   * What each room type's nights sold for a year earlier: the days between `today` and the same
   * weekday this year, and the average price of the rooms sold that night.
   */
  async soldLastYear(
    listings: readonly ListingDay[],
    ahead: number,
    spread: number,
    yearDays: number,
  ): Promise<Map<string, Map<number, number>>> {
    if (listings.length === 0) return new Map();
    const rows = await rawRows<{ id: string; sold: Array<[number, number]> }>(
      this.tx,
      sql`select id, json_agg(json_build_array(day, price) order by day) as sold from (
          select f.room_type_id as id, f.date + ${yearDays}::int - l.today as day, round(avg(f.room_revenue_minor))::bigint as price
          from ${days(listings)} join property p on p.id = l.id
            join fact_room_night f on f.property_id = l.id and f.status = 'confirmed' and f.currency = p.currency and f.room_revenue_minor > 0
              and f.date >= l.today - ${yearDays + spread}::int and f.date < l.today - ${yearDays - spread - ahead}::int
          where f.room_type_id is not null group by 1, 2
        ) nights group by id`,
    );
    return new Map(rows.map((r) => [r.id, new Map(r.sold)]));
  }

  /** Rooms and bookings per night ahead: by property id, and by city over every live listing. */
  async booked(
    from: string,
    ahead: number,
  ): Promise<{
    byProperty: Map<string, Map<string, NightShare>>;
    byCity: Map<string, Map<string, NightShare>>;
  }> {
    const rows = await rawRows<{
      id: string | null;
      city: string | null;
      nights: Array<[string, number, number]>;
    }>(
      this.tx,
      sql`select id, city, json_agg(json_build_array(date::text, sold, available) order by date) as nights from (
          select k.property_id as id, c.city, k.date, sum(least(k.rooms_sold, k.rooms_available))::int as sold, sum(k.rooms_available)::int as available
          from agg_daily_kpi k join (select p.id, nullif(lower(btrim(p.address->>'city')), '') as city from property p
              where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live') c on c.id = k.property_id
          where k.org_id = ${this.orgId} and k.date >= ${from} and k.date < ${from}::date + ${ahead}::int
          group by grouping sets ((k.property_id, k.date), (c.city, k.date))
        ) nights where id is not null or city is not null group by id, city`,
    );
    const share = (nights: Array<[string, number, number]>) =>
      new Map(nights.map(([d, sold, available]) => [d, { sold, available }]));
    const byProperty = new Map<string, Map<string, NightShare>>();
    const byCity = new Map<string, Map<string, NightShare>>();
    for (const r of rows)
      if (r.id) byProperty.set(r.id, share(r.nights));
      else byCity.set(r.city!, share(r.nights));
    return { byProperty, byCity };
  }

  /** How weekends and weekdays sold, per listing. */
  async weekShares(today: string, back: number): Promise<Map<string, WeekShare>> {
    const rows = await rawRows<{
      id: string;
      weekendSold: number;
      weekendAvailable: number;
      weekdaySold: number;
      weekdayAvailable: number;
    }>(
      this.tx,
      sql`select k.property_id as id,
          coalesce(sum(k.rooms_sold) filter (where ${isWeekend(sql`k.date`)}), 0)::int as "weekendSold",
          coalesce(sum(k.rooms_available) filter (where ${isWeekend(sql`k.date`)}), 0)::int as "weekendAvailable",
          coalesce(sum(k.rooms_sold) filter (where not ${isWeekend(sql`k.date`)}), 0)::int as "weekdaySold",
          coalesce(sum(k.rooms_available) filter (where not ${isWeekend(sql`k.date`)}), 0)::int as "weekdayAvailable"
        from agg_daily_kpi k join (select p.id, ${started} as since from property p where p.org_id = ${this.orgId} and p.archived_at is null) p on p.id = k.property_id
        where k.org_id = ${this.orgId} and k.date >= greatest(p.since, ${today}::date - ${back}::int) and k.date < ${today} group by 1`,
    );
    return new Map(
      rows.map((r) => [
        r.id,
        {
          weekend: { sold: r.weekendSold, available: r.weekendAvailable },
          weekday: { sold: r.weekdaySold, available: r.weekdayAvailable },
        },
      ]),
    );
  }

  // ---- guests and channels -----------------------------------------------------------------------

  /** Stays that end in the coming days, with the conversation to write in. */
  async leaving(
    listings: readonly ListingDay[],
    within: number,
  ): Promise<
    Array<{
      bookingId: string;
      threadId: string | null;
      propertyId: string;
      roomTypeId: string;
      arrival: string;
      departure: string;
    }>
  > {
    if (listings.length === 0) return [];
    return rawRows(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", br.room_type_id as "roomTypeId", br.checkin_date::text as arrival, br.checkout_date::text as departure,
          (select t.id from message_thread t where t.booking_id = b.id order by t.last_message_at desc nulls last limit 1) as "threadId"
        from ${days(listings)} join booking b on b.property_id = l.id and b.status <> 'cancelled'
          join booking_room br on br.booking_id = b.id and br.room_type_id is not null and ${comesSql()}
        where b.arrival_date <= l.today + ${within}::int and b.departure_date >= l.today
          and br.checkout_date >= l.today and br.checkout_date <= l.today + ${within}::int
        order by br.checkout_date, b.id`,
    );
  }

  /** Guests who are here or about to be and still owe money to the host (not to the channel). */
  async owing(
    listings: readonly ListingDay[],
    within: number,
  ): Promise<
    Array<{
      bookingId: string;
      propertyId: string;
      arrival: string;
      currency: string;
      dueMinor: number;
    }>
  > {
    if (listings.length === 0) return [];
    const rows = await rawRows<{
      bookingId: string;
      propertyId: string;
      arrival: string;
      currency: string;
      due: string | number;
    }>(
      this.tx,
      sql`select * from (select b.id as "bookingId", b.property_id as "propertyId", b.arrival_date::text as arrival, b.currency, ${BALANCE_DUE}::bigint as due
          from ${days(listings)} join booking b on b.property_id = l.id and b.status <> 'cancelled' and not ${nobodyCameSql()}
          where b.arrival_date <= l.today + ${within}::int and b.departure_date >= l.today) owing
        where due > 0 order by arrival, "bookingId"`,
    );
    return rows.map(({ due, ...r }) => ({ ...r, dueMinor: Number(due) }));
  }

  /** Every connection of the live listings, and what each channel brought them since `from`. */
  async channels(
    from: string,
    to: string,
  ): Promise<{
    connections: ChannelRow[];
    revenue: Array<{ propertyId: string; channel: string; minor: number }>;
  }> {
    const connections = await rawRows<ChannelRow>(
      this.tx,
      sql`select c.property_id as "propertyId", c.id, c.adapter_code as channel, (c.is_active and c.state = 'active') as works
        from channel_connection c join property p on p.id = c.property_id
        where c.org_id = ${this.orgId} and c.archived_at is null and c.state <> 'removed' and p.state = 'live' and p.archived_at is null
        order by c.created_at, c.id`,
    );
    const revenue = await rawRows<{ propertyId: string; channel: string; minor: string | number }>(
      this.tx,
      sql`select f.property_id as "propertyId", f.channel, sum(f.room_revenue_minor) as minor
        from fact_room_night f join property p on p.id = f.property_id and p.currency = f.currency
        where f.org_id = ${this.orgId} and f.status = 'confirmed' and f.date >= ${from} and f.date < ${to} group by 1, 2`,
    );
    return {
      connections,
      revenue: revenue.map((r) => ({ ...r, minor: Number(r.minor) })),
    };
  }

  // ---- what people decided ------------------------------------------------------------------------

  /**
   * What not to bring up again: per kind, the nights of a room type, and the keys of everything
   * else. A decision whose operation was undone, here or on the calendar, no longer counts.
   */
  async decided(
    today: string,
  ): Promise<
    Array<{ kind: OpportunityKind; roomTypeId: string | null; key: string; nights: string[] }>
  > {
    return rawRows(
      this.tx,
      sql`select d.kind, d.room_type_id as "roomTypeId", d.key, to_json(d.nights) as nights
        from opportunity_decision d left join bulk_operation o on o.id = d.operation_id
        where d.org_id = ${this.orgId} and d.undone_at is null and coalesce(o.state, 'applied') <> 'undone'
          and (d.hidden_until is null or d.hidden_until > ${today})
          and (d.nights = '{}'::date[] or d.nights[array_upper(d.nights, 1)] >= ${today}::date - 1)
          and d.decided_at > ${today}::date - 400`,
    );
  }

  /**
   * Keep what was decided. Everything one press did shares its moment (a transaction has one
   * `now()`), which is what makes it one entry in the list and one undo. Returns the first id.
   */
  async record(
    decision: "done" | "hidden",
    items: ReadonlyArray<{
      opportunity: Opportunity;
      operationId?: string | null;
      hiddenUntil?: string | null;
    }>,
    userId?: string,
  ): Promise<string | null> {
    const rows = items.map(({ opportunity: o, operationId, hiddenUntil }) => ({
      id: Id.next(),
      orgId: this.orgId,
      propertyId: o.propertyId,
      roomTypeId: o.roomTypeId,
      kind: o.kind,
      key: o.key,
      nights: o.nights,
      facts: o.facts,
      amountMinor: o.amountMinor,
      currency: o.currency,
      decision,
      hiddenUntil: hiddenUntil ?? null,
      operationId: operationId ?? null,
      decidedBy: userId ?? null,
    }));
    if (rows.length === 0) return null;
    await this.tx.insert(s.opportunityDecision).values(rows);
    return rows[0]!.id;
  }

  /** Take one press back; returns the operations its button wrote, to undo them too. */
  async takeBack(id: string): Promise<Array<{ propertyId: string; operationId: string }>> {
    const rows = await rawRows<{ propertyId: string; operationId: string | null }>(
      this.tx,
      sql`update opportunity_decision d set undone_at = now() where ${samePress(id)} and d.undone_at is null
        returning d.property_id as "propertyId", d.operation_id as "operationId"`,
    );
    return rows.flatMap((r) => (r.operationId ? [{ ...r, operationId: r.operationId }] : []));
  }

  /** What one press decided, done or hidden, also after it was taken back. */
  press(id: string): Promise<OpportunityRecord[]> {
    return this.records(samePress(id));
  }

  /** The latest things done, newest first, without the ones taken back. */
  done(presses: number): Promise<OpportunityRecord[]> {
    return this.records(sql`d.decision = 'done' and ${standing} and d.decided_at in (
      select distinct l.decided_at from opportunity_decision l left join bulk_operation lo on lo.id = l.operation_id
      where l.org_id = ${this.orgId} and l.decision = 'done' and l.undone_at is null and coalesce(lo.state, 'applied') <> 'undone'
      order by l.decided_at desc limit ${presses})`);
  }

  /** Nights sold after somebody acted on them, since a day: per currency. */
  async came(since: string): Promise<Array<{ currency: string; nights: number; minor: number }>> {
    const rows = await rawRows<{ currency: string; nights: number; minor: string | number }>(
      this.tx,
      // a night two presses were about is sold once
      sql`select b.currency, count(*)::int as nights, sum(brd.amount_minor)::bigint as minor
        from booking_room_day brd join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
        where brd.status = 'confirmed' and brd.org_id = ${this.orgId} and exists (
          select 1 from opportunity_decision d left join bulk_operation o on o.id = d.operation_id
          where d.org_id = ${this.orgId} and d.decision = 'done' and ${standing} and d.decided_at >= ${since}
            and d.property_id = brd.property_id and d.room_type_id = brd.room_type_id and brd.date = any(d.nights) and ${soldAfter})
        group by 1`,
    );
    return rows.map((r) => ({ ...r, minor: Number(r.minor) }));
  }

  private async records(where: ReturnType<typeof sql>): Promise<OpportunityRecord[]> {
    const rows = await rawRows<OpportunityRecord & { soldMinor: string | number }>(
      this.tx,
      sql`select d.id, d.property_id as "propertyId", p.title as "propertyTitle", d.room_type_id as "roomTypeId", d.kind, d.decision, to_json(d.nights) as nights,
          d.facts, d.amount_minor as "amountMinor", d.currency, d.decided_at::text as "decidedAt", d.hidden_until::text as "hiddenUntil",
          (d.undone_at is not null or coalesce(o.state, 'applied') = 'undone') as undone,
          coalesce(sold.n, 0)::int as "soldNights", coalesce(sold.minor, 0)::bigint as "soldMinor"
        from opportunity_decision d join property p on p.id = d.property_id left join bulk_operation o on o.id = d.operation_id
          left join lateral (
            select count(*) as n, sum(brd.amount_minor) as minor from booking_room_day brd
              join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
            where d.decision = 'done' and brd.property_id = d.property_id and brd.room_type_id = d.room_type_id
              and brd.date = any(d.nights) and brd.status = 'confirmed' and ${soldAfter}
          ) sold on true
        where d.org_id = ${this.orgId} and ${where}
        order by d.decided_at desc, p.title, d.id`,
    );
    return rows.map((r) => ({
      ...r,
      amountMinor: Number(r.amountMinor),
      soldMinor: Number(r.soldMinor),
    }));
  }
}

/** Neither taken back here nor undone on the calendar. */
const standing = sql`d.undone_at is null and coalesce(o.state, 'applied') <> 'undone'`;
/** Everything one press did: the same person at the same moment. */
const samePress = (id: string) =>
  sql`(d.decided_at, coalesce(d.decided_by::text, '')) = (select x.decided_at, coalesce(x.decided_by::text, '') from opportunity_decision x where x.id = ${id})`;
/**
 * Booked after the decision. The guest who was asked to stay on already had a booking: every one
 * of those nights in it came from asking.
 */
const soldAfter = sql`(${BOOKED_AT} >= d.decided_at
  or (d.kind = 'extend' and b.id::text = d.facts->>'bookingId'))`;
