import {
  channelKey,
  Id,
  LOOK_AHEAD_DAYS,
  MAX_CLOSED_NIGHTS,
  MAX_GAP_NIGHTS,
  PACE_DAYS,
  type ListingRef,
  type OpenRun,
  type Opportunity,
  type OpportunityFacts,
  type OpportunityKind,
  type RateCell,
  type RestrictionValues,
} from "@pms/core";
import { sql } from "drizzle-orm";
import { dayThere, MADE_AT } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKING_DUE } from "./booking-money.js";

/** What somebody did with an opportunity, and what it has brought in since. */
export interface OpportunityActionRow extends ListingRef {
  id: string;
  key: string;
  kind: OpportunityKind;
  state: "applied" | "undone";
  valueMinor: number | null;
  detail: Record<string, string | number>;
  /** Nights nobody could have booked before the fix; null when that cannot be said. */
  freed: number | null;
  operationId: string | null;
  /** The day at the listing. */
  actedOn: string;
  actedByName: string | null;
  /** Bookings made since on those nights. */
  soldNights: number;
  soldMinor: number;
}

const num = (v: string | number | null | undefined): number => Number(v ?? 0);
const amount = (v: string | number | null): number | null => (v === null ? null : Number(v));

/** The last day on which a review can be answered. */
const CLOSES_ON = dayThere(sql`r.reply_expires_at`);

/**
 * The facts behind the opportunities list, read from the calendar and the bookings each time
 * so that a fix disappears from the list the moment it is made, and the decisions people took.
 */
export class DrizzleOpportunityRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async facts(today: string): Promise<OpportunityFacts> {
    return {
      today,
      runs: await this.runs(today),
      ...(await this.closedAndUnpriced(today)),
      occupancy: await this.occupancy(today),
      smart: await this.smart(),
      due: await this.due(today),
      reviews: await this.reviews(today),
      channels: await this.channels(today),
      noGuide: await this.noGuide(),
    };
  }

  /**
   * Rooms of live listings, the rate plans a guest can book them under, and the nights that
   * still have a free room. A derived plan follows its parent's rules, so only base plans
   * count; one that is sold on the booking site alone counts only where that site is on.
   */
  private calendar(today: string) {
    return sql`rt as (
        select rt.id, rt.property_id, rt.count_of_rooms as rooms, p.currency,
          case when count(*) over (partition by p.id) > 1 then p.title || ' · ' || rt.title else p.title end as listing
        from room_type rt join property p on p.id = rt.property_id
        where rt.org_id = ${this.orgId} and rt.archived_at is null and p.archived_at is null and p.state = 'live'),
      plan as (
        select rp.id, rp.room_type_id from rate_plan rp join rt on rt.id = rp.room_type_id
          left join booking_engine_settings be on be.property_id = rp.property_id
        where rp.archived_at is null and rp.parent_rate_plan_id is null and (not rp.direct_only or coalesce(be.enabled, false))),
      free as (
        select ad.room_type_id, ad.date, ad.available,
          ad.date - (row_number() over (partition by ad.room_type_id order by ad.date))::int as run
        from availability_day ad join rt on rt.id = ad.room_type_id
        where ad.date between ${today}::date and ${today}::date + ${LOOK_AHEAD_DAYS}::int and ad.available > 0)`;
  }

  /** Short runs of open nights in one-room listings, where at least one night has a stay rule. */
  private async runs(today: string): Promise<OpenRun[]> {
    const rows = await rawRows<
      ListingRef & {
        roomTypeId: string;
        run: string;
        ratePlanId: string;
        nights: Array<{ date: string; values: RestrictionValues }>;
      }
    >(
      this.tx,
      sql`with ${this.calendar(today)},
        short as (
          select f.room_type_id, f.run from free f join rt on rt.id = f.room_type_id and rt.rooms = 1
          group by f.room_type_id, f.run
          having count(*) <= ${MAX_GAP_NIGHTS} and max(f.date) < ${today}::date + ${LOOK_AHEAD_DAYS}::int),
        cell as (
          select s.room_type_id, s.run, plan.id as plan, f.date, coalesce(rd.values, '{}'::jsonb) as v
          from short s join free f on f.room_type_id = s.room_type_id and f.run = s.run
            join plan on plan.room_type_id = s.room_type_id
            left join rate_day rd on rd.rate_plan_id = plan.id and rd.date = f.date),
        ruled as (
          select room_type_id, run from cell group by room_type_id, run
          having bool_or(greatest((v->>'minStay')::int, (v->>'minStayArrival')::int, (v->>'minStayThrough')::int) > 1
            or (v->>'closedToArrival')::boolean or (v->>'closedToDeparture')::boolean))
        select rt.property_id as "propertyId", rt.listing, rt.currency, c.room_type_id as "roomTypeId", c.run::text as run, c.plan as "ratePlanId",
          json_agg(json_build_object('date', c.date::text, 'values', c.v) order by c.date) as nights
        from ruled join cell c on c.room_type_id = ruled.room_type_id and c.run = ruled.run join rt on rt.id = c.room_type_id
        group by rt.property_id, rt.listing, rt.currency, c.room_type_id, c.run, c.plan
        order by c.room_type_id, c.run, c.plan`,
    );
    const out = new Map<string, OpenRun>();
    for (const { run, ratePlanId, nights, ...r } of rows) {
      const at = `${r.roomTypeId}|${run}`;
      const known = out.get(at) ?? { ...r, plans: [] };
      known.plans.push({ ratePlanId, nights });
      out.set(at, known);
    }
    return [...out.values()];
  }

  /** Free rooms on nights that every plan has closed, and on nights that no plan has a price for. */
  private async closedAndUnpriced(
    today: string,
  ): Promise<Pick<OpportunityFacts, "closed" | "unpriced">> {
    const night = sql`night as (
        select f.room_type_id, f.date, bool_and(coalesce((rd.values->>'stopSell')::boolean, false)) as closed,
          min((rd.values->>'rate')::bigint) as asking
        from free f join plan on plan.room_type_id = f.room_type_id
          left join rate_day rd on rd.rate_plan_id = plan.id and rd.date = f.date
        group by f.room_type_id, f.date)`;
    const closed = await rawRows<
      Omit<OpportunityFacts["closed"][number], "askingMinor"> & { asking: string | number | null }
    >(
      this.tx,
      sql`with ${this.calendar(today)}, ${night},
        shut as (select *, date - (row_number() over (partition by room_type_id order by date))::int as run from night where closed)
        select rt.property_id as "propertyId", rt.listing, rt.currency, rt.id as "roomTypeId",
          (select json_agg(plan.id order by plan.id) from plan where plan.room_type_id = rt.id) as "ratePlanIds",
          min(s.date)::text as "from", max(s.date)::text as "to", count(*)::int as nights, sum(s.asking) as asking
        from shut s join rt on rt.id = s.room_type_id
        group by rt.property_id, rt.listing, rt.currency, rt.id, s.run
        having count(*) <= ${MAX_CLOSED_NIGHTS} and max(s.date) < ${today}::date + ${LOOK_AHEAD_DAYS}::int
        order by rt.id, min(s.date)`,
    );
    const unpriced = await rawRows<OpportunityFacts["unpriced"][number]>(
      this.tx,
      sql`with ${this.calendar(today)}, ${night}
        select rt.property_id as "propertyId", rt.listing, rt.currency, rt.id as "roomTypeId",
          count(*)::int as nights, min(n.date)::text as "from"
        from night n join rt on rt.id = n.room_type_id where n.asking is null and not n.closed
        group by rt.property_id, rt.listing, rt.currency, rt.id order by rt.id`,
    );
    return {
      closed: closed.map(({ asking, ...c }) => ({ ...c, askingMinor: amount(asking) })),
      unpriced,
    };
  }

  /** Booked and open nights of the coming month, and what the open ones ask on average. */
  private async occupancy(today: string): Promise<OpportunityFacts["occupancy"]> {
    const rows = await rawRows<
      Omit<OpportunityFacts["occupancy"][number], "openAverageMinor"> & {
        average: string | number | null;
      }
    >(
      this.tx,
      sql`with ${this.calendar(today)},
        night as (
          select rt.property_id, f.date, f.available, min((rd.values->>'rate')::bigint) as asking
          from free f join rt on rt.id = f.room_type_id join plan on plan.room_type_id = f.room_type_id
            join rate_day rd on rd.rate_plan_id = plan.id and rd.date = f.date and not coalesce((rd.values->>'stopSell')::boolean, false)
          where f.date < ${today}::date + ${PACE_DAYS}::int
          group by rt.property_id, f.room_type_id, f.date, f.available),
        open as (
          select property_id, sum(available)::int as n,
            round(sum(asking * available) filter (where asking is not null) / nullif(sum(available) filter (where asking is not null), 0)) as average
          from night group by property_id)
        select p.id as "propertyId", p.title as listing, p.currency,
          (select count(*)::int from booking_room_day brd where brd.property_id = p.id and brd.status = 'confirmed'
            and brd.date >= ${today}::date and brd.date < ${today}::date + ${PACE_DAYS}::int) as booked,
          coalesce(open.n, 0) as open, open.average,
          coalesce((select json_agg(plan.id order by plan.id) from plan join rt on rt.id = plan.room_type_id where rt.property_id = p.id), '[]'::json) as "ratePlanIds",
          exists (select 1 from smart_pricing sp where sp.property_id = p.id and coalesce(sp.settings->>'mode', 'off') <> 'off') as "smartPricing"
        from property p left join open on open.property_id = p.id
        where p.id in (select property_id from rt) order by p.id`,
    );
    return rows.map(({ average, ...r }) => ({ ...r, openAverageMinor: amount(average) }));
  }

  /** Smart prices that wait for somebody to say yes. */
  private async smart(): Promise<OpportunityFacts["smart"]> {
    const rows = await rawRows<
      Omit<OpportunityFacts["smart"][number], "nowAverageMinor" | "rulesAverageMinor"> & {
        now: string | null;
        rules: string | null;
      }
    >(
      this.tx,
      sql`select * from (
          select rp.id as "ratePlanId", p.id as "propertyId", p.currency,
            case when count(*) over (partition by p.id) = 1 then p.title
              else p.title || ' · ' || case when rt.title = p.title then rp.title else rt.title end end as listing,
            sp.settings->>'mode' as mode, coalesce((sp.last_run->>'changed')::int, 0) as nights,
            coalesce((sp.last_run->>'openNights')::int, 0) as "openNights",
            sp.last_run->>'nowAverageMinor' as now, sp.last_run->>'rulesAverageMinor' as rules
          from rate_plan rp join room_type rt on rt.id = rp.room_type_id join property p on p.id = rp.property_id
            left join smart_pricing sp on sp.rate_plan_id = rp.id
          where rp.org_id = ${this.orgId} and rp.archived_at is null and rt.archived_at is null and rp.parent_rate_plan_id is null
            and p.archived_at is null and p.state <> 'archived') x
        where x.mode = 'suggest' and x.nights > 0 order by x.nights desc, x."ratePlanId"`,
    );
    return rows.map(({ now, rules, ...r }) => ({
      ...r,
      nowAverageMinor: amount(now),
      rulesAverageMinor: amount(rules),
    }));
  }

  /** What guests who are here, or arrive within the week, still owe. */
  private async due(today: string): Promise<OpportunityFacts["due"]> {
    const rows = await rawRows<
      Omit<OpportunityFacts["due"][number], "dueMinor"> & { due: string | number }
    >(
      this.tx,
      sql`select * from (
          select p.id as "propertyId", p.title as listing, b.currency, b.id as "bookingId",
            b.arrival_date::text as arrival, ${BOOKING_DUE} as due
          from booking b join property p on p.id = b.property_id
          where b.org_id = ${this.orgId} and b.status <> 'cancelled' and p.archived_at is null
            and b.departure_date > ${today}::date and b.arrival_date <= ${today}::date + 7) x
        where x.due > 0 order by x.arrival, x."bookingId"`,
    );
    return rows.map(({ due, ...r }) => ({ ...r, dueMinor: num(due) }));
  }

  private reviews(today: string): Promise<OpportunityFacts["reviews"]> {
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", p.title as listing, p.currency, count(*)::int as waiting,
          min(r.rating)::int as lowest, min(${CLOSES_ON})::text as "closesOn"
        from review r join property p on p.id = r.property_id
        where r.org_id = ${this.orgId} and p.archived_at is null and r.response_state = 'pending' and r.can_respond and not r.hidden
          and (r.reply_expires_at is null or ${CLOSES_ON} >= ${today}::date)
        group by p.id, p.title, p.currency order by p.id`,
    );
  }

  /** Where each listing is sold, and what each channel brought it in the last year. */
  private async channels(today: string): Promise<OpportunityFacts["channels"]> {
    const rows = await rawRows<
      ListingRef & { codes: string[]; bookings: Record<string, number> | null }
    >(
      this.tx,
      sql`select p.id as "propertyId", p.title as listing, p.currency,
          coalesce((select json_agg(distinct c.adapter_code) from channel_connection c
            where c.property_id = p.id and c.archived_at is null and c.is_active and c.state in ('active', 'mapped')), '[]'::json) as codes,
          (select json_object_agg(x.channel, x.n) from (select f.channel, count(*)::int as n from fact_booking f
            where f.property_id = p.id and f.status <> 'cancelled' and f.booked_date > ${today}::date - 365 group by f.channel) x) as bookings
        from property p where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live' order by p.id`,
    );
    return rows.map(({ codes, bookings, ...r }) => ({
      ...r,
      connected: [...new Set(codes.map((c) => channelKey(c)))],
      bookings: bookings ?? {},
    }));
  }

  private noGuide(): Promise<ListingRef[]> {
    return rawRows(
      this.tx,
      sql`select p.id as "propertyId", p.title as listing, p.currency from property p
        where p.org_id = ${this.orgId} and p.archived_at is null and p.state = 'live'
          and not exists (select 1 from property_guide g where g.property_id = p.id and g.published)
        order by p.title, p.id`,
    );
  }

  /** The nights of these plans that a guest could still book, with what they ask. */
  async openCells(ratePlanIds: readonly string[], from: string, to: string): Promise<RateCell[]> {
    if (ratePlanIds.length === 0) return [];
    return rawRows(
      this.tx,
      sql`select rd.rate_plan_id as "ratePlanId", rd.date::text as date, rd.values
        from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
          join availability_day ad on ad.room_type_id = rp.room_type_id and ad.date = rd.date and ad.available > 0
        where rp.id = any(array[${sql.join(
          ratePlanIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}]) and rd.date between ${from} and ${to} and rd.values ? 'rate' and not coalesce((rd.values->>'stopSell')::boolean, false)
        order by rd.rate_plan_id, rd.date`,
    );
  }

  // ---- decisions -----------------------------------------------------------------------------------

  /** Keys that stay off the list today: put off, dismissed, or just acted on and still settling. */
  async hidden(today: string): Promise<Set<string>> {
    const rows = await rawRows<{ key: string }>(
      this.tx,
      sql`select key from (
          select distinct on (a.key) a.key, a.state, a.until, bo.state as fix from opportunity_action a
            left join bulk_operation bo on bo.id = a.operation_id
          where a.org_id = ${this.orgId} order by a.key, a.acted_at desc, a.id desc) latest
        where state = 'dismissed' or (until > ${today}::date and coalesce(fix, 'applied') <> 'undone')`,
    );
    return new Set(rows.map((r) => r.key));
  }

  async record(
    o: Opportunity,
    action: {
      state: "applied" | "snoozed" | "dismissed";
      until?: string | undefined;
      operationId?: string | undefined;
      userId?: string | undefined;
      nowIso: string;
    },
  ): Promise<string> {
    const id = Id.next();
    await this.tx.execute(sql`
      insert into opportunity_action (id, org_id, property_id, key, kind, listing, state, until, value_minor, currency, detail, frees, operation_id, acted_by, acted_at)
      values (${id}, ${this.orgId}, ${o.propertyId}, ${o.key}, ${o.kind}, ${o.listing}, ${action.state}, ${action.until ?? null}, ${o.valueMinor}, ${o.currency},
        ${JSON.stringify(o.detail)}::jsonb, ${o.frees ? JSON.stringify(o.frees) : null}::jsonb, ${action.operationId ?? null}, ${action.userId ?? null}, ${action.nowIso})`);
    return id;
  }

  /** Take back "not now" or "don't show again": the opportunity is on the list again. */
  async restore(propertyId: string, key: string): Promise<void> {
    await this.tx.execute(
      sql`delete from opportunity_action where org_id = ${this.orgId} and property_id = ${propertyId} and key = ${key} and state in ('snoozed', 'dismissed')`,
    );
  }

  /** What a bulk operation was made for, when it came from this list. */
  async kindOf(operationId: string): Promise<OpportunityKind | null> {
    const [r] = await rawRows<{ kind: OpportunityKind }>(
      this.tx,
      sql`select kind from opportunity_action where org_id = ${this.orgId} and operation_id = ${operationId} limit 1`,
    );
    return r?.kind ?? null;
  }

  /**
   * What was done, newest first, with the bookings that came in since on nights that could not
   * have been booked before. That is the whole claim: a price change is never given a result.
   * A fix undone anywhere, here or in the calendar's own history, is undone here.
   */
  async done(limit = 30): Promise<OpportunityActionRow[]> {
    const rows = await rawRows<
      Omit<OpportunityActionRow, "valueMinor" | "soldMinor"> & {
        value: string | number | null;
        sold: string | number | null;
      }
    >(
      this.tx,
      sql`with a as (
          select oa.*, coalesce(bo.state, 'applied') as fix from opportunity_action oa
            left join bulk_operation bo on bo.id = oa.operation_id
          where oa.org_id = ${this.orgId} and oa.state = 'applied' order by oa.acted_at desc, oa.id desc limit ${limit}),
        sold as (
          select a.id, count(*)::int as nights, sum(brd.amount_minor) as minor
          from a cross join lateral jsonb_array_elements_text(a.frees->'dates') as d(date)
            join booking_room_day brd on brd.property_id = a.property_id and brd.date = d.date::date
              and brd.room_type_id = (a.frees->>'roomTypeId')::uuid and brd.status = 'confirmed'
            join booking_room br on br.id = brd.booking_room_id
            join booking b on b.id = br.booking_id and b.status <> 'cancelled'
          where a.fix <> 'undone' and a.frees is not null and ${MADE_AT} > a.acted_at
          group by a.id)
        select a.id, a.key, a.kind, a.fix as state, a.property_id as "propertyId", a.listing, a.currency, a.value_minor as value, a.detail,
          jsonb_array_length(a.frees->'dates') as freed, a.operation_id as "operationId", ${dayThere(sql`a.acted_at`)}::text as "actedOn",
          u.name as "actedByName", coalesce(sold.nights, 0) as "soldNights", sold.minor as sold
        from a join property p on p.id = a.property_id left join sold on sold.id = a.id left join "user" u on u.id = a.acted_by
        order by a.acted_at desc, a.id desc`,
    );
    return rows.map(({ value, sold, ...r }) => ({
      ...r,
      valueMinor: amount(value),
      soldMinor: num(sold),
    }));
  }

  /** What is put off or dismissed, so that it can be brought back. */
  async putAside(today: string): Promise<
    Array<
      Pick<OpportunityActionRow, "key" | "kind" | "listing" | "propertyId" | "detail"> & {
        until: string | null;
      }
    >
  > {
    return rawRows(
      this.tx,
      sql`select * from (
          select distinct on (key) key, kind, listing, property_id as "propertyId", detail, state, until::text as until from opportunity_action
          where org_id = ${this.orgId} order by key, acted_at desc, id desc) latest
        where state = 'dismissed' or (state = 'snoozed' and until > ${today}) order by listing, key limit 100`,
    );
  }
}
