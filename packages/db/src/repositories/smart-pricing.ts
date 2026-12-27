import {
  AUTOMATED_RATE_SOURCES,
  PACE_LEADS,
  paceFromCounts,
  parseSmartPricing,
  type NightExplanation,
  type NightState,
  type PaceHistory,
  type PastNight,
  type PriceFactor,
  type PricePoint,
  type SmartPricingSettings,
} from "@pms/core";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";

/** What the last run did, or would do while it only suggests. */
export interface SmartRunSummary {
  /** Nights changed (automatic) or waiting to be applied (suggest). */
  changed: number;
  kept: number;
  refused: number;
  /** The next 30 open nights: what the calendar asks and what the rules say, on average. */
  openNights: number;
  nowAverageMinor: number | null;
  rulesAverageMinor: number | null;
  operationId?: string;
  error?: string;
}

/** A base rate plan and its smart pricing, as the overview lists them. */
export interface SmartPricingPlan {
  ratePlanId: string;
  ratePlanTitle: string;
  roomTypeId: string;
  roomTypeTitle: string;
  rooms: number;
  propertyId: string;
  propertyTitle: string;
  currency: string;
  timezone: string;
  city: string | null;
  /** Other base rate plans at the property, so a listing with one is shown by its name alone. */
  plansAtProperty: number;
  settings: SmartPricingSettings;
  configured: boolean;
  version: number;
  startedAt: string | null;
  lastRunAt: string | null;
  lastRun: SmartRunSummary | null;
}

export interface SmartNight extends NightState {
  /** When a person last set this night; null when automation did. */
  handEditedAt: string | null;
}

const num = (v: string | number | null | undefined): number => Number(v ?? 0);

/** The day a booking was made: its first revision, or its row when there is none. */
const BOOKED_ON = sql`coalesce((select min(r.inserted_at)::date from booking_revision r where r.booking_id = b.id), b.created_at::date)`;

/** Smart pricing settings, its inputs from the calendar and bookings, and its explanations. */
export class DrizzleSmartPricingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Every base rate plan of the account, with its settings; derived plans follow their parent. */
  async plans(
    filter: { propertyId?: string; ratePlanId?: string } = {},
  ): Promise<SmartPricingPlan[]> {
    const rows = await rawRows<
      Omit<SmartPricingPlan, "settings" | "configured"> & { settings: unknown }
    >(
      this.tx,
      sql`select rp.id as "ratePlanId", rp.title as "ratePlanTitle", rt.id as "roomTypeId", rt.title as "roomTypeTitle",
          rt.count_of_rooms as rooms, p.id as "propertyId", p.title as "propertyTitle", p.currency, p.timezone,
          nullif(trim(p.address->>'city'), '') as city,
          count(*) over (partition by p.id)::int as "plansAtProperty",
          sp.settings, coalesce(sp.version, 0) as version, sp.started_at::text as "startedAt",
          sp.last_run_at::text as "lastRunAt", sp.last_run as "lastRun"
        from rate_plan rp
          join room_type rt on rt.id = rp.room_type_id
          join property p on p.id = rp.property_id
          left join smart_pricing sp on sp.rate_plan_id = rp.id
        where rp.archived_at is null and rt.archived_at is null and rp.parent_rate_plan_id is null
          and p.archived_at is null and p.state <> 'archived'
          ${filter.propertyId ? sql`and p.id = ${filter.propertyId}` : sql``}
        order by p.title, rp.created_at, rp.id`,
    );
    return rows
      .filter((r) => !filter.ratePlanId || r.ratePlanId === filter.ratePlanId)
      .map((r) => ({
        ...r,
        settings: parseSmartPricing(r.settings),
        configured: r.settings !== null,
      }));
  }

  /** Save the settings. Turning automatic on starts the clock that hand-typed prices are kept from. */
  async save(input: {
    ratePlanId: string;
    propertyId: string;
    settings: SmartPricingSettings;
    userId?: string | undefined;
    nowIso: string;
  }): Promise<void> {
    const clean = JSON.stringify(parseSmartPricing(input.settings));
    const auto = input.settings.mode === "automatic";
    await this.tx.execute(sql`
      insert into smart_pricing (rate_plan_id, org_id, property_id, settings, version, started_at, updated_by, updated_at)
      values (${input.ratePlanId}, ${this.orgId}, ${input.propertyId}, ${clean}::jsonb, 1, ${auto ? input.nowIso : null}, ${input.userId ?? null}, ${input.nowIso})
      on conflict (rate_plan_id) do update set settings = excluded.settings, version = smart_pricing.version + 1,
        started_at = case when ${auto} then coalesce(smart_pricing.started_at, excluded.started_at) else null end,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  }

  async recordRun(ratePlanId: string, atIso: string, run: SmartRunSummary): Promise<void> {
    await this.tx.execute(
      sql`update smart_pricing set last_run_at = ${atIso}, last_run = ${JSON.stringify(run)}::jsonb where rate_plan_id = ${ratePlanId}`,
    );
  }

  /**
   * The calendar of one room type under one rate plan, night by night. It stops where the
   * calendar does: a night past the seeded horizon has no cell to write a price into.
   */
  async nights(
    plan: { ratePlanId: string; roomTypeId: string },
    from: string,
    to: string,
  ): Promise<SmartNight[]> {
    const rows = await rawRows<{
      date: string;
      sellable: number;
      booked: number;
      rate: string | number | null;
      min_stay: number | null;
      closed: boolean | null;
      source: string | null;
      updated_at: string | null;
      usual: number | null;
    }>(
      this.tx,
      sql`with d as (select generate_series(${from}::date, least(${to}::date,
            coalesce((select max(date) from rate_day where rate_plan_id = ${plan.ratePlanId}), ${from}::date - 1)), interval '1 day')::date as date),
        rt as (select count_of_rooms as n from room_type where id = ${plan.roomTypeId}),
        bk as (select brd.date, count(*)::int as n from booking_room_day brd
          join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
          where brd.room_type_id = ${plan.roomTypeId} and brd.status = 'confirmed' and b.status <> 'cancelled'
            and brd.date between ${from} and ${to} group by brd.date),
        bl as (select d.date, count(*)::int as n from unit_block ub join d on d.date >= ub.date_from and d.date < ub.date_to
          where ub.room_type_id = ${plan.roomTypeId} and ub.cancelled_at is null and ub.reduces_availability group by d.date)
        select d.date::text as date, greatest(rt.n - coalesce(bl.n, 0), 0)::int as sellable, coalesce(bk.n, 0) as booked,
          (rd.values->>'rate')::bigint as rate, (rd.values->>'minStay')::int as min_stay,
          (rd.values->>'stopSell')::boolean as closed, rd.source, rd.updated_at::text as updated_at,
          spn.usual_min_stay as usual
        from d cross join rt left join bk on bk.date = d.date left join bl on bl.date = d.date
          left join rate_day rd on rd.rate_plan_id = ${plan.ratePlanId} and rd.date = d.date
          left join smart_price_night spn on spn.rate_plan_id = ${plan.ratePlanId} and spn.date = d.date
        order by d.date`,
    );
    const ours = new Set<string>(AUTOMATED_RATE_SOURCES);
    return rows.map((r) => ({
      date: r.date,
      sellable: r.sellable,
      booked: r.booked,
      ...(r.closed ? { closed: true } : {}),
      ...(r.rate === null ? {} : { rateMinor: Number(r.rate) }),
      ...(r.min_stay === null ? {} : { minStay: r.min_stay }),
      // once a person writes the night, their minimum stay is the usual one
      usualMinStay: r.source === "smart_pricing" ? r.usual : null,
      handEditedAt: r.source === null || ours.has(r.source) ? null : r.updated_at,
    }));
  }

  /** Nights that have been and gone: what sold, for how much, how far ahead, and what was asked. */
  async past(
    plan: { ratePlanId: string; roomTypeId: string },
    from: string,
    to: string,
  ): Promise<PastNight[]> {
    const rows = await rawRows<{
      date: string;
      sellable: number;
      booked: number;
      sold: string | number;
      asked: string | number | null;
      lead: number | null;
    }>(
      this.tx,
      sql`with d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date),
        rt as (select count_of_rooms as n from room_type where id = ${plan.roomTypeId}),
        bk as (select brd.date, count(*)::int as n, sum(brd.amount_minor)::bigint as amount, max(brd.date - ${BOOKED_ON}) as lead
          from booking_room_day brd join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
          where brd.room_type_id = ${plan.roomTypeId} and brd.status = 'confirmed' and b.status <> 'cancelled'
            and brd.date between ${from} and ${to} group by brd.date),
        bl as (select d.date, count(*)::int as n from unit_block ub join d on d.date >= ub.date_from and d.date < ub.date_to
          where ub.room_type_id = ${plan.roomTypeId} and ub.cancelled_at is null and ub.reduces_availability group by d.date)
        select d.date::text as date, greatest(rt.n - coalesce(bl.n, 0), 0)::int as sellable, coalesce(bk.n, 0) as booked,
          coalesce(bk.amount, 0) as sold, (rd.values->>'rate')::bigint as asked, bk.lead
        from d cross join rt left join bk on bk.date = d.date left join bl on bl.date = d.date
          left join rate_day rd on rd.rate_plan_id = ${plan.ratePlanId} and rd.date = d.date
        order by d.date`,
    );
    return rows.map((r) => ({
      date: r.date,
      sellable: r.sellable,
      booked: r.booked,
      soldMinor: num(r.sold),
      askedMinor: r.asked === null ? null : num(r.asked),
      bookedLead: r.lead,
    }));
  }

  /**
   * How early nights sell, from the last year: this property's own, or the whole account's when
   * it is too new to have a pattern. Nights before the property took bookings are not counted.
   */
  async pace(today: string, propertyId?: string): Promise<PaceHistory> {
    const counts = PACE_LEADS.map(
      (lead) => sql`count(*) filter (where greatest(s.lead, 0) >= ${lead})::int`,
    );
    const [r] = await rawRows<{ nights: string | number; booked: number[] }>(
      this.tx,
      sql`with p as (
          select p.id, greatest(${today}::date - 365, least(p.created_at::date,
            coalesce((select min(${BOOKED_ON}) from booking b where b.property_id = p.id), p.created_at::date))) as start
          from property p where p.archived_at is null ${propertyId ? sql`and p.id = ${propertyId}` : sql``}),
        rooms as (select coalesce(sum(rt.count_of_rooms * greatest(${today}::date - p.start, 0)), 0) as n
          from p join room_type rt on rt.property_id = p.id and rt.archived_at is null),
        blocked as (select coalesce(sum(greatest(least(ub.date_to, ${today}::date) - greatest(ub.date_from, p.start), 0)), 0) as n
          from p join unit_block ub on ub.property_id = p.id and ub.cancelled_at is null and ub.reduces_availability),
        s as (select brd.date - ${BOOKED_ON} as lead from p
          join booking_room_day brd on brd.property_id = p.id and brd.date >= p.start and brd.date < ${today}::date and brd.status = 'confirmed'
          join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id and b.status <> 'cancelled')
        select (select n from rooms) - (select n from blocked) as nights,
          (select json_build_array(${sql.join(counts, sql`, `)}) from s) as booked`,
    );
    return paceFromCounts(num(r?.nights), r?.booked ?? []);
  }

  /** The account's other rooms in the same city, by night: a small market of one's own. */
  async nearby(
    plan: { roomTypeId: string; city: string | null },
    from: string,
    to: string,
  ): Promise<Map<string, { sellable: number; booked: number }>> {
    if (!plan.city) return new Map();
    const rows = await rawRows<{ date: string; sellable: number; booked: number }>(
      this.tx,
      sql`with near as (select rt.id, rt.count_of_rooms as n from room_type rt join property p on p.id = rt.property_id
          where rt.id <> ${plan.roomTypeId} and rt.archived_at is null and p.archived_at is null and p.state = 'live'
            and lower(trim(p.address->>'city')) = lower(${plan.city})),
        d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date),
        bk as (select brd.date, count(*)::int as n from booking_room_day brd join near on near.id = brd.room_type_id
          join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
          where brd.status = 'confirmed' and b.status <> 'cancelled' and brd.date between ${from} and ${to} group by brd.date),
        bl as (select d.date, count(*)::int as n from unit_block ub join near on near.id = ub.room_type_id
          join d on d.date >= ub.date_from and d.date < ub.date_to
          where ub.cancelled_at is null and ub.reduces_availability group by d.date)
        select d.date::text as date, greatest((select coalesce(sum(n), 0) from near) - coalesce(bl.n, 0), 0)::int as sellable,
          coalesce(bk.n, 0) as booked
        from d left join bk on bk.date = d.date left join bl on bl.date = d.date`,
    );
    return new Map(rows.map((r) => [r.date, { sellable: r.sellable, booked: r.booked }]));
  }

  /** What a first set of numbers can be read from: nights sold, and nights the calendar prices. */
  async pricePoints(
    plan: { ratePlanId: string; roomTypeId: string },
    today: string,
  ): Promise<{ sold: PricePoint[]; calendar: PricePoint[] }> {
    const sold = await rawRows<{ date: string; minor: string | number }>(
      this.tx,
      sql`select brd.date::text as date, brd.amount_minor as minor from booking_room_day brd
        join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id
        where brd.room_type_id = ${plan.roomTypeId} and brd.status = 'confirmed' and b.status <> 'cancelled'
          and brd.amount_minor > 0 and brd.date between ${today}::date - 730 and ${today}::date + 365`,
    );
    const calendar = await rawRows<{ date: string; minor: string | number }>(
      this.tx,
      sql`select date::text as date, (values->>'rate')::bigint as minor from rate_day
        where rate_plan_id = ${plan.ratePlanId} and values ? 'rate' and date between ${today}::date and ${today}::date + 365`,
    );
    const points = (rows: typeof sold): PricePoint[] =>
      rows.map((r) => ({ date: r.date, minor: num(r.minor) }));
    return { sold: points(sold), calendar: points(calendar) };
  }

  // ---- explanations ------------------------------------------------------------------------------

  async saveExplanations(
    plan: { ratePlanId: string; propertyId: string },
    version: number,
    nights: readonly NightExplanation[],
    nowIso: string,
  ): Promise<void> {
    if (nights.length === 0) return;
    const rows = nights.map((n) => ({
      date: n.date,
      price: n.priceMinor,
      min_stay: n.minStay,
      usual: n.usualMinStay,
      factors: n.factors,
    }));
    await this.tx.execute(sql`
      insert into smart_price_night (rate_plan_id, org_id, property_id, date, price_minor, min_stay, usual_min_stay, factors, settings_version, applied_at)
      select ${plan.ratePlanId}, ${this.orgId}, ${plan.propertyId}, x.date, x.price, x.min_stay, x.usual, x.factors, ${version}, ${nowIso}
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(date date, price bigint, min_stay int, usual int, factors jsonb)
      on conflict (rate_plan_id, date) do update set price_minor = excluded.price_minor, min_stay = excluded.min_stay,
        usual_min_stay = excluded.usual_min_stay, factors = excluded.factors, settings_version = excluded.settings_version, applied_at = excluded.applied_at`);
  }

  /** Why these nights have the price they have; only where smart pricing was the last to write. */
  async explanations(
    ratePlanIds: readonly string[],
    from: string,
    to: string,
  ): Promise<
    Array<{
      ratePlanId: string;
      date: string;
      priceMinor: number;
      factors: PriceFactor[];
      settingsVersion: number;
      appliedAt: string;
    }>
  > {
    if (ratePlanIds.length === 0) return [];
    const rows = await rawRows<{
      ratePlanId: string;
      date: string;
      priceMinor: string | number;
      factors: PriceFactor[];
      settingsVersion: number;
      appliedAt: string;
    }>(
      this.tx,
      sql`select n.rate_plan_id as "ratePlanId", n.date::text as date, n.price_minor as "priceMinor", n.factors,
          n.settings_version as "settingsVersion", n.applied_at::text as "appliedAt"
        from smart_price_night n join rate_day rd on rd.rate_plan_id = n.rate_plan_id and rd.date = n.date and rd.source = 'smart_pricing'
        where n.date between ${from} and ${to} and n.rate_plan_id in (${sql.join(
          ratePlanIds.map((id) => sql`${id}`),
          sql`, `,
        )})
        order by n.rate_plan_id, n.date`,
    );
    return rows.map((r) => ({ ...r, priceMinor: num(r.priceMinor) }));
  }
}
