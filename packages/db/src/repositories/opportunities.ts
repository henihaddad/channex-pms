import { sql } from "drizzle-orm";
import {
  Id,
  writtenByMail,
  type ChannelListing,
  type LateStays,
  type LeavingStay,
  type Opportunity,
  type OpportunityKind,
  type RestrictionValues,
  type SalesHistory,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { comesSql } from "./absent.js";
import { BOOKED_AT } from "./booked-at.js";
import { providerCodeSql } from "./channel-name.js";
import { PERSON } from "./guest-writing.js";

/** A listing and its own today: every day here is counted from there. */
export interface ListingDay {
  id: string;
  today: string;
}

/** A listing that guests can book. */
export interface OpenListing {
  id: string;
  title: string;
  currency: string;
  timezone: string;
  /** Nights that stay free between two stays, to prepare the place (spec 06 §6.4). */
  prepares: number;
}

/** A night of a base plan: days from today, what it says, and who said so when. */
export type PlanNightRow = [
  day: number,
  version: number,
  values: RestrictionValues,
  source: string,
  /** Only where smart pricing is on: that is what has to know. */
  editedAt: string | null,
];
/** A night of a room type: days from today, rooms nobody is in, and those guests can have now. */
export type RoomNightRow = [day: number, free: number, open: number, opensLater: boolean | null];

/** How to write to a guest: the language of their conversation, and whether a message would arrive. */
export interface GuestReader {
  language: string | null;
  reachable: boolean;
}

/** Something somebody did about an opportunity, and what came of it. */
export interface OpportunityDone {
  pressId: string;
  kind: OpportunityKind;
  propertyId: string;
  propertyTitle: string;
  roomTypeId: string | null;
  bookingId: string | null;
  nights: string[];
  /** ISO instant, UTC. */
  at: string;
  /** What takes it back on the calendar. */
  operationId: string | null;
  /** The question to the guest, as long as it has not left and can be called back. */
  waiting: { threadId: string; messageId: string } | null;
  currency: string;
  soldNights: number;
  soldMinor: number;
}

const days = (listings: readonly ListingDay[]) =>
  sql`jsonb_to_recordset(${JSON.stringify(listings)}::jsonb) as l(id uuid, today date)`;

/** What was undone on the calendar counts as if nobody had said anything. */
const OPERATION = sql`left join bulk_operation o on o.id = d.operation_id`;
const STANDS = sql`coalesce(o.state, 'applied') <> 'undone'`;

/**
 * Nights of a decision that were sold because of it: booked after it, or by the very guest who was
 * asked to stay on, in the booking they had or in another one.
 */
const SOLD = sql`booking_room_day n join booking_room br on br.id = n.booking_room_id and ${comesSql()}
    join booking b on b.id = br.booking_id and b.status <> 'cancelled'
  where n.property_id = d.property_id and n.room_type_id = d.room_type_id and n.date = any(d.nights) and n.status = 'confirmed'
    and case when d.kind = 'extend'
      then (select ${PERSON} from guest g where g.id = b.guest_id) = (select ${PERSON} from booking a join guest g on g.id = a.guest_id where a.id = d.booking_id)
      else ${BOOKED_AT} >= d.decided_at end`;

/** What opportunities are found in, and what people decided about them (spec 11 §11.8). */
export class DrizzleOpportunityRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- the calendar ahead ---------------------------------------------------------------------

  async listings(): Promise<OpenListing[]> {
    return rawRows(
      this.tx,
      sql`select p.id, p.title, p.currency, p.timezone, coalesce(br.gap_nights, 0) as prepares
        from property p left join booking_rules br on br.property_id = p.id
        where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live' order by p.title, p.id`,
    );
  }

  /** The coming nights of every base plan that still have a room, by plan. */
  async planNights(
    listings: readonly ListingDay[],
    ahead: number,
  ): Promise<Map<string, PlanNightRow[]>> {
    const rows = await rawRows<{ id: string; nights: PlanNightRow[] }>(
      this.tx,
      sql`select rp.id, json_agg(json_build_array(r.date - l.today, r.version, r.values - 'rates', r.source,
            case when sp.enabled_at is not null then r.updated_at::text end) order by r.date) as nights
        from ${days(listings)} join rate_plan rp on rp.property_id = l.id and rp.archived_at is null and rp.parent_rate_plan_id is null
          left join smart_pricing sp on sp.rate_plan_id = rp.id
          join rate_day r on r.rate_plan_id = rp.id and r.date >= l.today and r.date < l.today + ${ahead}::int
          join availability_day a on a.room_type_id = rp.room_type_id and a.date = r.date and a.available > 0
        group by rp.id`,
    );
    return new Map(rows.map((r) => [r.id, r.nights]));
  }

  /** The coming nights of every room type, sold ones included. */
  async roomNights(
    listings: readonly ListingDay[],
    ahead: number,
  ): Promise<Map<string, RoomNightRow[]>> {
    const rows = await rawRows<{ id: string; nights: RoomNightRow[] }>(
      this.tx,
      sql`select rt.id, json_agg(json_build_array(a.date - l.today, a.available, a.open_direct, a.kept_why = 'window') order by a.date) as nights
        from ${days(listings)} join room_type rt on rt.property_id = l.id and rt.archived_at is null
          join availability_day a on a.room_type_id = rt.id and a.date >= l.today and a.date < l.today + ${ahead}::int
        group by rt.id`,
    );
    return new Map(rows.map((r) => [r.id, r.nights]));
  }

  /** Nights with a private note, as `plan|date`: whoever closed one of them wrote why. */
  async notedNights(listings: readonly ListingDay[]): Promise<Set<string>> {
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
  async sales(from: string, to: string): Promise<SalesHistory> {
    const sold = await rawRows<{ lead: number; n: number }>(
      this.tx,
      sql`select greatest(f.date - b.booked_date, 0) as lead, sum(f.rooms)::int as n
        from fact_room_night f join fact_booking b on b.booking_id = f.booking_id
        where f.org_id = ${this.orgId} and f.status = 'confirmed' and f.date >= ${from} and f.date < ${to} group by 1`,
    );
    const [free] = await rawRows<{ n: number }>(
      this.tx,
      sql`select coalesce(sum(greatest(k.rooms_available - k.rooms_sold, 0)), 0)::int as n
        from agg_daily_kpi k join property p on p.id = k.property_id and p.archived_at is null and p.state = 'live'
        where k.org_id = ${this.orgId} and k.date >= ${from} and k.date < ${to}`,
    );
    return { soldByLead: new Map(sold.map((r) => [r.lead, r.n])), unsold: free!.n };
  }

  /** The middle length of stays booked in the last week before arrival; under `null`, everybody's. */
  async lateStays(since: string): Promise<Map<string | null, LateStays>> {
    const rows = await rawRows<LateStays & { id: string | null }>(
      this.tx,
      sql`select property_id as id, percentile_disc(0.5) within group (order by nights)::int as nights, count(*)::int as bookings
        from fact_booking where org_id = ${this.orgId} and status = 'confirmed' and lead_days between 0 and 7 and booked_date >= ${since}
        group by grouping sets ((property_id), ())`,
    );
    return new Map(rows.map(({ id, ...late }) => [id, late]));
  }

  // ---- guests and channels -----------------------------------------------------------------------

  /**
   * Stays whose last night is one of the next `within`, by the room they leave from. Somebody the
   * host does not want again (spec 08 GST-5) is not asked to stay longer.
   */
  async leaving(listings: readonly ListingDay[], within: number): Promise<LeavingStay[]> {
    return rawRows(
      this.tx,
      sql`select b.id as "bookingId", n.room_type_id as "roomTypeId", br.checkin_date::text as arrival, br.checkout_date::text as departure
        from ${days(listings)} join booking_room_day n on n.property_id = l.id and n.status = 'confirmed' and n.room_type_id is not null
            and n.date >= l.today and n.date < l.today + ${within}::int
          join booking_room br on br.id = n.booking_room_id and br.checkout_date = n.date + 1 and ${comesSql()}
          join booking b on b.id = br.booking_id and b.status <> 'cancelled'
          left join guest g on g.id = b.guest_id
        where not exists (select 1 from guest w where w.barred_at is not null and coalesce(w.same_as, w.id) = ${PERSON})
        order by br.checkout_date, b.id`,
    );
  }

  /** By booking. Whoever is written to by mail (spec 09 §9.5a) can only be asked at an address. */
  async readers(bookingIds: readonly string[]): Promise<Map<string, GuestReader>> {
    const rows = await rawRows<{
      id: string;
      language: string | null;
      channel: string;
      mail: boolean;
    }>(
      this.tx,
      sql`select b.id, coalesce(t.triage ->> 'language', t.guest_language, g.language) as language,
          ${providerCodeSql(sql`b.ota_name`)} as channel, g.email_enc is not null as mail
        from booking b left join guest g on g.id = b.guest_id
          left join lateral (select guest_language, triage from message_thread where booking_id = b.id order by created_at limit 1) t on true
        where b.id = any(${uuids(bookingIds)})`,
    );
    return new Map(
      rows.map(({ id, language, channel, mail }) => [
        id,
        { language, reachable: mail || !writtenByMail(channel) },
      ]),
    );
  }

  /** One person asks a guest at a time: whoever comes second sees what the first one did. */
  async holdStay(bookingId: string): Promise<void> {
    await this.tx.execute(sql`select 1 from booking where id = ${bookingId} for update`);
  }

  /** What every listing is connected to, and the room revenue each channel brought it. */
  async channels(
    from: string,
    to: string,
  ): Promise<Map<string, Pick<ChannelListing, "connections" | "revenue">>> {
    const rows = await rawRows<{
      id: string;
      connections: ChannelListing["connections"] | null;
      revenue: ChannelListing["revenue"] | null;
    }>(
      this.tx,
      sql`select p.id,
          (select json_agg(json_build_object('channel', c.adapter_code, 'works', c.is_active and c.state = 'active'))
            from channel_connection c where c.property_id = p.id and c.archived_at is null and c.state <> 'removed') as connections,
          (select json_agg(json_build_object('channel', r.channel, 'minor', r.minor)) from (
            select f.channel, sum(f.room_revenue_minor) as minor from fact_room_night f
            where f.property_id = p.id and f.currency = p.currency and f.status = 'confirmed' and f.date >= ${from} and f.date < ${to}
            group by f.channel) r) as revenue
        from property p where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live'`,
    );
    return new Map(
      rows.map((r) => [r.id, { connections: r.connections ?? [], revenue: r.revenue ?? [] }]),
    );
  }

  // ---- what people decided ------------------------------------------------------------------------

  /** What not to bring up again: nights of a room type for the kinds about nights, else the key. */
  async decided(
    today: string,
  ): Promise<
    Array<{ kind: OpportunityKind; roomTypeId: string | null; key: string; nights: string[] }>
  > {
    return rawRows(
      this.tx,
      // nobody decides about a night that is more than a year away
      sql`select d.kind, d.room_type_id as "roomTypeId", d.key, to_json(d.nights) as nights from opportunity_decision d ${OPERATION}
        where d.org_id = ${this.orgId} and d.decided_at > ${today}::date - 400 and ${STANDS}
          and (d.hidden_until is null or d.hidden_until > ${today}::date)`,
    );
  }

  /** Keep what one press decided. */
  async record(
    press: { id: string; decision: "done" | "hidden"; by: string | null },
    items: ReadonlyArray<{
      opportunity: Opportunity;
      operationId?: string;
      messageId?: string;
      hiddenUntil?: string | null;
    }>,
  ): Promise<void> {
    if (items.length === 0) return;
    await this.tx.insert(s.opportunityDecision).values(
      items.map(({ opportunity: o, operationId, messageId, hiddenUntil }) => ({
        id: Id.next(),
        orgId: this.orgId,
        pressId: press.id,
        propertyId: o.propertyId,
        roomTypeId: o.roomTypeId,
        bookingId: o.facts.kind === "extend" ? o.facts.bookingId : null,
        kind: o.kind,
        key: o.key,
        nights: o.nights,
        decision: press.decision,
        hiddenUntil: hiddenUntil ?? null,
        operationId: operationId ?? null,
        messageId: messageId ?? null,
        decidedBy: press.by,
      })),
    );
  }

  /** The operations a press wrote on the calendar that still stand. */
  async written(pressId: string): Promise<Array<{ propertyId: string; operationId: string }>> {
    return rawRows(
      this.tx,
      sql`select d.property_id as "propertyId", d.operation_id as "operationId" from opportunity_decision d ${OPERATION}
        where d.org_id = ${this.orgId} and d.press_id = ${pressId} and d.operation_id is not null and ${STANDS} order by d.id`,
    );
  }

  /** Take a "not now" back. Says how many opportunities that was. */
  async unhide(pressId: string): Promise<number> {
    const rows = await rawRows(
      this.tx,
      sql`delete from opportunity_decision where org_id = ${this.orgId} and press_id = ${pressId} and decision = 'hidden' returning 1`,
    );
    return rows.length;
  }

  /** What the latest presses did, newest first, without what was undone since. */
  async done(presses: number): Promise<OpportunityDone[]> {
    const rows = await rawRows<OpportunityDone & { soldMinor: string | number }>(
      this.tx,
      sql`with latest as (
          select d.press_id, max(d.decided_at) as at from opportunity_decision d ${OPERATION}
          where d.org_id = ${this.orgId} and d.decision = 'done' and ${STANDS} group by 1 order by 2 desc, 1 desc limit ${presses})
        select d.press_id as "pressId", d.kind, d.property_id as "propertyId", p.title as "propertyTitle", d.room_type_id as "roomTypeId", d.booking_id as "bookingId",
          to_json(d.nights) as nights, ${isoAt(sql`d.decided_at`)} as at, d.operation_id as "operationId", p.currency, sold.n as "soldNights", sold.minor as "soldMinor",
          case when m.id is not null then jsonb_build_object('threadId', m.thread_id, 'messageId', m.id) end as waiting
        from latest join opportunity_decision d on d.press_id = latest.press_id ${OPERATION} join property p on p.id = d.property_id
          left join message m on m.id = d.message_id and m.delivery_state in ('scheduled', 'held')
          cross join lateral (select count(*)::int as n, coalesce(sum(n.amount_minor), 0)::bigint as minor from ${SOLD}) sold
        where ${STANDS} order by latest.at desc, d.press_id, p.title, d.nights, d.id`,
    );
    return rows.map((r) => ({ ...r, soldMinor: Number(r.soldMinor) }));
  }

  /** Nights sold after somebody acted on them, from a day on: a night two presses were about counts once. */
  async came(since: string): Promise<Array<{ currency: string; nights: number; minor: number }>> {
    const rows = await rawRows<{ currency: string; nights: number; minor: string | number }>(
      this.tx,
      sql`select currency, count(*)::int as nights, sum(minor)::bigint as minor from (
          select distinct sold.* from opportunity_decision d ${OPERATION}
            cross join lateral (select n.booking_room_id, n.date, b.currency, n.amount_minor as minor from ${SOLD}) sold
          where d.org_id = ${this.orgId} and d.decision = 'done' and d.decided_at >= ${since}::date and ${STANDS}) nights
        group by 1 order by 3 desc`,
    );
    return rows.map((r) => ({ ...r, minor: Number(r.minor) }));
  }
}
