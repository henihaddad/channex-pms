import { sql } from "drizzle-orm";
import {
  LocalDate,
  parsePricingDefaults,
  parseSmartPricing,
  type DemandNight,
  type LeadRow,
  type OwnSeason,
  type PlannedNight,
  type PriceRounding,
  type PriceStep,
  type PricedNight,
  type RateCell,
  type RestrictionValues,
  type SmartNight,
  type SmartPricingSettings,
  AUTOMATED_RATE_SOURCES,
} from "@pms/core";
import * as s from "../schema/index.js";
import { dayThere, todayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKED_AT, BOOKED_AT_ISO } from "./booked-at.js";
import { GUEST_ELSEWHERE } from "./calendar-links.js";
import { roomsPerNight } from "./inventory.js";

/** A base rate plan as smart pricing sees it, with the settings the host saved for it. */
export interface SmartPlanRow {
  ratePlanId: string;
  ratePlanTitle: string;
  roomTypeId: string;
  roomTypeTitle: string;
  units: number;
  propertyId: string;
  propertyTitle: string;
  photoUrl: string | null;
  currency: string;
  timezone: string;
  country: string | null;
  city: string | null;
  rounding: PriceRounding;
  settings: SmartPricingSettings;
  version: number;
  enabledAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  /** How many base plans the property has: one means its name says it all. */
  plansOfProperty: number;
}

export type SuggestionState = "open" | "applied" | "steady" | "hand" | "dismissed";

/** One stored night: what smart pricing thinks of it and what became of that. */
export interface SuggestionRow {
  ratePlanId: string;
  propertyId: string;
  date: string;
  state: SuggestionState;
  priceMinor: number;
  currentMinor: number | null;
  minStay: number | null;
  rail: "floor" | "ceiling" | "step" | null;
  steps: PriceStep[];
  baselineMinor: number | null;
  applied: Array<{ at: string; minor: number; by: string | null }>;
  computedAt: string;
}

/** What a plan's stored nights add up to, for the portfolio page and Today. */
export interface SmartPlanTotals {
  ratePlanId: string;
  open: number;
  up: number;
  down: number;
  openValueMinor: number;
  hand: number;
  atFloor: number;
  atCeiling: number;
  applied: number;
  /** Average price of the next 30 free nights now, and at the suggested prices. */
  nowMinor: number | null;
  suggestedMinor: number | null;
}

const list = (ids: readonly string[]) =>
  sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );

const automated = new Set<string>(AUTOMATED_RATE_SOURCES);

/**
 * When a person last said something about a night, or null: it was one of us, or they said it before
 * smart pricing was switched on (`enabledAt`), and those are the prices it was switched on over.
 */
export const handEditedAt = (
  night: { source: string | null; editedAt: string | null },
  enabledAt: string | null,
): string | null =>
  enabledAt !== null &&
  night.source !== null &&
  !automated.has(night.source) &&
  night.editedAt !== null &&
  Date.parse(night.editedAt) > Date.parse(enabledAt)
    ? night.editedAt
    : null;

/** The day a booking was made, on the calendar of its listing. */
const BOOKED_ON = dayThere(BOOKED_AT);

/** Smart pricing's settings, its nights, and what it reads from bookings (spec 06 §6.5c). */
export class DrizzleSmartPricingRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- settings ------------------------------------------------------------------------------

  async plans(
    f: { propertyId?: string; ratePlanId?: string; active?: boolean } = {},
  ): Promise<SmartPlanRow[]> {
    const rows = await rawRows<{
      ratePlanId: string;
      ratePlanTitle: string;
      roomTypeId: string;
      roomTypeTitle: string;
      units: number;
      propertyId: string;
      propertyTitle: string;
      photoUrl: string | null;
      currency: string;
      timezone: string;
      country: string | null;
      city: string | null;
      pricing: unknown;
      mode: string | null;
      strategy: string | null;
      base_minor: number | null;
      min_minor: number | null;
      max_minor: number | null;
      max_step_bps: number | null;
      hold_hours: number | null;
      factors: unknown;
      window_days: number | null;
      version: number | null;
      enabledAt: string | null;
      lastRunAt: string | null;
      lastError: string | null;
      plansOfProperty: number;
    }>(
      this.tx,
      sql`select rp.id as "ratePlanId", rp.title as "ratePlanTitle", rt.id as "roomTypeId", rt.title as "roomTypeTitle",
          rt.count_of_rooms as units, p.id as "propertyId", p.title as "propertyTitle", p.currency, p.timezone,
          nullif(p.address->>'country', '') as country, nullif(p.address->>'city', '') as city, p.settings->'pricing' as pricing,
          coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position, ph.id limit 1),
            p.settings #>> '{content,photos,0}') as "photoUrl",
          sp.mode, sp.strategy, sp.base_minor, sp.min_minor, sp.max_minor, sp.max_step_bps, sp.hold_hours, sp.factors,
          sp.window_days, sp.version, sp.enabled_at::text as "enabledAt", sp.last_run_at::text as "lastRunAt", sp.last_error as "lastError",
          (count(*) over (partition by p.id))::int as "plansOfProperty"
        from rate_plan rp
        join room_type rt on rt.id = rp.room_type_id and rt.archived_at is null
        join property p on p.id = rp.property_id
        left join smart_pricing sp on sp.rate_plan_id = rp.id
        where rp.archived_at is null and rp.parent_rate_plan_id is null and p.archived_at is null and p.state <> 'archived'
          ${f.propertyId ? sql`and p.id = ${f.propertyId}` : sql``}
        order by p.title, rt.title, rp.created_at, rp.id`,
    );
    return rows
      .filter((r) => !f.ratePlanId || r.ratePlanId === f.ratePlanId)
      .filter((r) => !f.active || (r.mode !== null && r.mode !== "off"))
      .map((r) => ({
        ratePlanId: r.ratePlanId,
        ratePlanTitle: r.ratePlanTitle,
        roomTypeId: r.roomTypeId,
        roomTypeTitle: r.roomTypeTitle,
        units: r.units,
        propertyId: r.propertyId,
        propertyTitle: r.propertyTitle,
        photoUrl: r.photoUrl,
        currency: r.currency,
        timezone: r.timezone,
        country: r.country,
        city: r.city,
        rounding: parsePricingDefaults(r.pricing).rounding,
        settings: parseSmartPricing(
          r.mode === null
            ? {}
            : {
                mode: r.mode,
                strategy: r.strategy,
                baseMinor: r.base_minor,
                minMinor: r.min_minor,
                maxMinor: r.max_minor,
                maxStepBps: r.max_step_bps,
                holdHours: r.hold_hours,
                factors: r.factors,
                windowDays: r.window_days,
              },
        ),
        version: r.version ?? 0,
        enabledAt: r.enabledAt,
        lastRunAt: r.lastRunAt,
        lastError: r.lastError,
        plansOfProperty: r.plansOfProperty,
      }));
  }

  /** Save what the host decided. Turning it on starts the clock hand edits are read from. */
  async save(
    plan: { ratePlanId: string; propertyId: string },
    next: SmartPricingSettings,
    userId: string | null,
    nowIso: string,
  ): Promise<void> {
    const on = next.mode !== "off";
    await this.tx.execute(sql`
      insert into smart_pricing (rate_plan_id, org_id, property_id, mode, strategy, base_minor, min_minor, max_minor, max_step_bps, hold_hours, factors, window_days, version, enabled_at, updated_by, updated_at)
      values (${plan.ratePlanId}, ${this.orgId}, ${plan.propertyId}, ${next.mode}, ${next.strategy}, ${next.baseMinor}, ${next.minMinor}, ${next.maxMinor}, ${next.maxStepBps}, ${next.holdHours}, ${JSON.stringify(next.factors)}::jsonb, ${next.windowDays}, 1, ${on ? nowIso : null}::timestamptz, ${userId}, now())
      on conflict (rate_plan_id) do update set
        mode = excluded.mode, strategy = excluded.strategy, base_minor = excluded.base_minor, min_minor = excluded.min_minor,
        max_minor = excluded.max_minor, max_step_bps = excluded.max_step_bps, hold_hours = excluded.hold_hours,
        factors = excluded.factors, window_days = excluded.window_days, version = smart_pricing.version + 1,
        enabled_at = case when excluded.mode = 'off' then null else coalesce(smart_pricing.enabled_at, excluded.enabled_at) end,
        updated_by = excluded.updated_by, updated_at = now()`);
  }

  async recordRun(ratePlanId: string, at: string, error: string | null): Promise<void> {
    await this.tx.execute(
      sql`update smart_pricing set last_run_at = ${at}::timestamptz, last_error = ${error} where rate_plan_id = ${ratePlanId}`,
    );
  }

  // ---- what the engine reads -------------------------------------------------------------------

  /** The plan's nights from `from` to `to`, both included: price, stay limits, units, sold and blocked. */
  async nights(
    plan: Pick<SmartPlanRow, "ratePlanId" | "roomTypeId" | "units">,
    from: string,
    to: string,
    /** Hand edits older than this are the prices smart pricing was switched on over. */
    enabledAt: string | null,
  ): Promise<SmartNight[]> {
    const rows = await rawRows<{
      date: string;
      rate: string | number | null;
      minStay: number | null;
      closed: boolean | null;
      source: string | null;
      editedAt: string | null;
      sold: number;
      blocked: number;
      minStayBefore: number | null;
    }>(
      this.tx,
      sql`with d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date),
        sold as (select x.date, count(*)::int as n from booking_room_day x
          join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
          where x.room_type_id = ${plan.roomTypeId} and x.date between ${from} and ${to} and x.status = 'confirmed' and b.status <> 'cancelled'
          group by x.date),
        bl as (select d.date, count(*) filter (where not x.guest)::int as n, count(*) filter (where x.guest)::int as guests
          from unit_block ub join d on d.date >= ub.date_from and d.date < ub.date_to
            left join calendar_link_entry e on e.block_id = ub.id cross join lateral (select ${GUEST_ELSEWHERE} as guest) x
          where ub.room_type_id = ${plan.roomTypeId} and ub.cancelled_at is null and ub.reduces_availability group by d.date)
        select d.date::text as date, (rd.values->>'rate')::bigint as rate, (rd.values->>'minStay')::int as "minStay",
          -- a night the booking rules keep from guests has no price to improve; one that only opens later has
          coalesce((rd.values->>'stopSell')::boolean, false) or coalesce(ad.kept_why in ('notice', 'preparation') and ad.available > 0 and ad.open_direct = 0, false) as closed, rd.source, rd.updated_at::text as "editedAt",
          -- sold through another listing of the same rooms (spec 06 §6.2a) or on a linked site (§6.7a) is as full as sold here
          coalesce(sold.n, 0) + coalesce(ad.taken, 0) + coalesce(bl.guests, 0) as sold, coalesce(bl.n, 0) as blocked, ps.min_stay_before as "minStayBefore"
        from d left join rate_day rd on rd.rate_plan_id = ${plan.ratePlanId} and rd.date = d.date
        left join sold on sold.date = d.date left join bl on bl.date = d.date
        left join price_suggestion ps on ps.rate_plan_id = ${plan.ratePlanId} and ps.date = d.date
        left join availability_day ad on ad.room_type_id = ${plan.roomTypeId} and ad.date = d.date
        order by d.date`,
    );
    return rows.map((r) => ({
      date: r.date,
      rateMinor: r.rate === null ? null : Number(r.rate),
      minStay: r.minStay,
      units: plan.units,
      sold: r.sold,
      blocked: r.blocked,
      closed: r.closed === true,
      handEditedAt: handEditedAt(r, enabledAt),
      minStayBefore: r.minStayBefore,
    }));
  }

  /** The furthest night the plan has a price for. */
  async horizon(ratePlanId: string): Promise<string | null> {
    const [r] = await rawRows<{ d: string | null }>(
      this.tx,
      sql`select max(date)::text as d from rate_day where rate_plan_id = ${ratePlanId}`,
    );
    return r?.d ?? null;
  }

  /**
   * Past nights per room type for up to two years, unsold ones included: what the demand
   * model learns from. A room type's history starts with its first stay, so the months
   * before a place existed do not read as empty ones.
   */
  async history(before: string, days = 730): Promise<Map<string, DemandNight[]>> {
    const from = LocalDate.parse(before).minusDays(days).toString();
    const units = await rawRows<{ id: string; units: number }>(
      this.tx,
      sql`select rt.id, rt.count_of_rooms as units from room_type rt join property p on p.id = rt.property_id where p.archived_at is null and rt.archived_at is null`,
    );
    const sold = await rawRows<{
      id: string;
      date: string;
      sold: number;
      revenue: string | number;
    }>(
      this.tx,
      sql`select x.room_type_id as id, x.date::text as date, count(*)::int as sold, sum(x.amount_minor) as revenue
        from booking_room_day x join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
        where x.property_id in (select id from property where archived_at is null) and x.room_type_id is not null
          and x.date >= ${from} and x.date < ${before} and x.status = 'confirmed' and b.status <> 'cancelled'
        group by x.room_type_id, x.date`,
    );
    // what another listing of the same rooms or a linked site sold says nothing about the demand here
    const blocked = await rawRows<{ id: string; date: string; n: number }>(
      this.tx,
      sql`select id, date::text as date, sum(n)::int as n from (
          select ub.room_type_id as id, g.d::date as date, count(*) as n from unit_block ub
            cross join lateral generate_series(greatest(ub.date_from, ${from}::date), least(ub.date_to, ${before}::date) - 1, interval '1 day') g(d)
            where ub.cancelled_at is null and ub.reduces_availability and ub.date_to > ${from} and ub.date_from < ${before}
            group by ub.room_type_id, g.d
          union all
          select a.room_type_id, a.date, a.taken from availability_day a where a.taken > 0 and a.date >= ${from} and a.date < ${before}) x
        group by 1, 2`,
    );
    const key = (id: string, date: string) => `${id}|${date}`;
    const soldBy = new Map(sold.map((r) => [key(r.id, r.date), r]));
    const blockedBy = new Map(blocked.map((r) => [key(r.id, r.date), r.n]));
    const first = new Map<string, string>();
    for (const r of sold) {
      const f = first.get(r.id);
      if (!f || r.date < f) first.set(r.id, r.date);
    }
    const out = new Map<string, DemandNight[]>();
    for (const u of units) {
      const start = first.get(u.id);
      if (!start) continue;
      const nights: DemandNight[] = [];
      for (let d = LocalDate.parse(start); d.toString() < before; d = d.plusDays(1)) {
        const date = d.toString();
        const x = soldBy.get(key(u.id, date));
        nights.push({
          date,
          // nights a linked site keeps closed can lie on a stay here
          available: Math.max(x?.sold ?? 0, u.units - (blockedBy.get(key(u.id, date)) ?? 0)),
          sold: x?.sold ?? 0,
          revenueMinor: Number(x?.revenue ?? 0),
        });
      }
      out.set(u.id, nights);
    }
    return out;
  }

  /** How many days before each night it was booked, over the last two years of stays. */
  async leads(before: string, days = 730): Promise<LeadRow[]> {
    const from = LocalDate.parse(before).minusDays(days).toString();
    const rows = await rawRows<{ lead: number; n: number }>(
      this.tx,
      // from the nights to their bookings, each looked up by its key: as quick on the day a host
      // moves in with a year of bookings, before the database knows how many there are
      sql`select (n.date - w.booked) as lead, count(*)::int as n
        from (select br.booking_id, array_agg(x.date) as nights from booking_room_day x join booking_room br on br.id = x.booking_room_id
          where x.status = 'confirmed' and x.date >= ${from} and x.date < ${before} group by br.booking_id) s
        join booking b on b.id = s.booking_id join property p on p.id = b.property_id
        cross join lateral (select ${BOOKED_ON} as booked offset 0) w cross join unnest(s.nights) as n(date)
        where p.archived_at is null and b.status <> 'cancelled' and n.date >= w.booked
        group by 1`,
    );
    return rows.map((r) => ({ leadDays: r.lead, nights: r.n }));
  }

  /** Every place of the host in the given properties, night by night: units to sell and units sold. */
  async market(
    propertyIds: readonly string[],
    from: string,
    to: string,
  ): Promise<Map<string, { available: number; sold: number }>> {
    if (propertyIds.length === 0) return new Map();
    const rows = await rawRows<{ date: string; available: number; sold: number }>(
      this.tx,
      sql`with ${roomsPerNight({ where: sql`p.id in (${list(propertyIds)})`, from, to, closed: "all" })},
        sold as (select x.date, sum(coalesce(w.rooms, 1))::int as n from booking_room_day x join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
            left join whole w on w.id = x.room_type_id
          where x.property_id in (${list(propertyIds)}) and x.date between ${from} and ${to} and x.status = 'confirmed' and b.status <> 'cancelled' group by x.date)
        select r.date::text as date, sum(r.available)::int as available, coalesce(max(sold.n), 0) as sold
        from rooms r left join sold on sold.date = r.date group by r.date order by r.date`,
    );
    return new Map(rows.map((r) => [r.date, { available: r.available, sold: r.sold }]));
  }

  /** Sold nights with the day they were booked, for the replay (YR-3). */
  async soldNights(
    propertyIds: readonly string[],
    from: string,
    to: string,
  ): Promise<Array<{ roomTypeId: string; date: string; bookedOn: string; paidMinor: number }>> {
    if (propertyIds.length === 0) return [];
    const rows = await rawRows<{
      roomTypeId: string;
      date: string;
      bookedOn: string;
      paid: string | number;
    }>(
      this.tx,
      sql`select x.room_type_id as "roomTypeId", x.date::text as date, ${BOOKED_ON}::text as "bookedOn", x.amount_minor as paid
        from booking_room_day x join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id
          join property p on p.id = b.property_id
        where x.property_id in (${list(propertyIds)}) and x.room_type_id is not null and x.date between ${from} and ${to}
          and x.status = 'confirmed' and b.status <> 'cancelled' order by x.date`,
    );
    return rows.map((r) => ({
      roomTypeId: r.roomTypeId,
      date: r.date,
      bookedOn: r.bookedOn,
      paidMinor: Number(r.paid),
    }));
  }

  /** The host's seasons and events that carry a price change, this property's and the shared ones. */
  async seasons(propertyId: string): Promise<OwnSeason[]> {
    const rows = await this.tx
      .select({
        name: s.season.name,
        ranges: s.season.dateRanges,
        upliftBps: s.season.upliftBps,
      })
      .from(s.season)
      .where(
        sql`(${s.season.propertyId} = ${propertyId} or ${s.season.propertyId} is null) and ${s.season.upliftBps} is not null`,
      );
    return rows.map((r) => ({ name: r.name, ranges: r.ranges, upliftBps: r.upliftBps ?? 0 }));
  }

  // ---- what the engine leaves behind ---------------------------------------------------------------

  /**
   * Store a run. A suggestion a person dismissed stays dismissed while the engine says about
   * the same (within 5 %); a night a person has since priced forgets our price, so it never
   * counts as something we earned. Nights with nothing left to sell keep what was applied.
   */
  async storeRun(
    plan: Pick<SmartPlanRow, "ratePlanId" | "propertyId">,
    version: number,
    nights: readonly PlannedNight[],
    nowIso: string,
  ): Promise<void> {
    const gone = nights.filter((n) => n.state === "sold" || n.state === "closed");
    if (gone.length > 0)
      await this.tx.execute(
        sql`delete from price_suggestion where rate_plan_id = ${plan.ratePlanId} and applied = '[]'::jsonb and date in (${list(gone.map((n) => n.date))})`,
      );
    const rows = nights
      .filter((n) => n.state !== "sold" && n.state !== "closed")
      .map((n) => ({
        date: n.date,
        state: n.state === "move" ? "open" : n.state,
        price: n.priceMinor,
        current: n.currentMinor,
        min_stay: n.minStay,
        rail: n.rail,
        steps: n.steps,
      }));
    if (rows.length === 0) return;
    await this.tx.execute(sql`
      insert into price_suggestion as ps (rate_plan_id, date, org_id, property_id, state, price_minor, current_minor, min_stay, rail, steps, settings_version, computed_at)
      select ${plan.ratePlanId}, x.date, ${this.orgId}, ${plan.propertyId}, x.state, x.price, x.current, x.min_stay, x.rail, x.steps, ${version}, ${nowIso}::timestamptz
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(date date, state text, price integer, current integer, min_stay integer, rail text, steps jsonb)
      on conflict (rate_plan_id, date) do update set
        state = case
          when excluded.state = 'open' and ps.state = 'dismissed' and abs(excluded.price_minor - ps.dismissed_minor) * 20 <= ps.dismissed_minor then 'dismissed'
          when excluded.state = 'steady' and jsonb_array_length(ps.applied) > 0 then 'applied'
          else excluded.state end,
        price_minor = excluded.price_minor, current_minor = excluded.current_minor, min_stay = excluded.min_stay,
        rail = excluded.rail, steps = excluded.steps, settings_version = excluded.settings_version, computed_at = excluded.computed_at,
        applied = case when excluded.state = 'hand' then '[]'::jsonb else ps.applied end,
        baseline_minor = case when excluded.state = 'hand' then null else ps.baseline_minor end,
        min_stay_before = case when excluded.state = 'hand' then null else ps.min_stay_before end`);
  }

  /** Our prices went onto the calendar for these nights. */
  async markApplied(
    ratePlanId: string,
    dates: readonly string[],
    by: string | null,
    nowIso: string,
    /** The minimum stay each night had before, where the engine changed it. */
    minStayBefore: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (dates.length === 0) return;
    const rows = dates.map((date) => ({ date, before: minStayBefore.get(date) ?? null }));
    await this.tx.execute(sql`
      update price_suggestion ps set state = 'applied',
        baseline_minor = coalesce(ps.baseline_minor, ps.current_minor),
        applied = ps.applied || jsonb_build_array(jsonb_build_object('at', ${nowIso}::text, 'minor', ps.price_minor, 'by', ${by}::text)),
        -- the first minimum we replaced is the one to put back; once back, forget it
        min_stay_before = case when x.before is null then ps.min_stay_before
          when ps.min_stay_before is not null and ps.min_stay = ps.min_stay_before then null
          else coalesce(ps.min_stay_before, x.before) end,
        current_minor = ps.price_minor
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(date date, before integer)
      where ps.rate_plan_id = ${ratePlanId} and ps.date = x.date`);
  }

  /**
   * A person undid prices they had accepted: the nights go back to a suggestion waiting for an
   * answer, and the price they never sold at is not remembered as ours.
   */
  async reopen(ratePlanId: string, dates: readonly string[]): Promise<void> {
    if (dates.length === 0) return;
    await this.tx.execute(sql`
      update price_suggestion ps set applied = ps.applied - (-1),
        state = 'open',
        current_minor = coalesce((select (rd.values->>'rate')::integer from rate_day rd where rd.rate_plan_id = ps.rate_plan_id and rd.date = ps.date), ps.current_minor),
        baseline_minor = case when jsonb_array_length(ps.applied) <= 1 then null else ps.baseline_minor end,
        min_stay_before = case when jsonb_array_length(ps.applied) <= 1 then null else ps.min_stay_before end
      where ps.rate_plan_id = ${ratePlanId} and ps.state = 'applied' and ps.date in (${list(dates)})`);
  }

  /** Nights a person had priced by hand go back to smart pricing. */
  async release(ratePlanId: string, dates: readonly string[]): Promise<void> {
    if (dates.length === 0) return;
    await this.tx.execute(
      sql`update rate_day set source = 'smart_pricing_release' where rate_plan_id = ${ratePlanId} and date in (${list(dates)})`,
    );
  }

  async dismiss(ratePlanId: string, dates: readonly string[]): Promise<number> {
    if (dates.length === 0) return 0;
    const r = await this.tx.execute(
      sql`update price_suggestion set state = 'dismissed', dismissed_minor = price_minor where rate_plan_id = ${ratePlanId} and state = 'open' and date in (${list(dates)})`,
    );
    return Number((r as { rowCount?: number }).rowCount ?? 0);
  }

  /**
   * Stored nights of some plans, optionally only the ones waiting for a person. With `nowIso`, only
   * those that are not over at their place.
   */
  async suggestions(f: {
    propertyIds?: readonly string[];
    ratePlanIds?: readonly string[];
    nowIso?: string;
    from?: string;
    to?: string;
    states?: readonly SuggestionState[];
    limit?: number;
  }): Promise<SuggestionRow[]> {
    if (f.propertyIds?.length === 0 || f.ratePlanIds?.length === 0) return [];
    const rows = await rawRows<Omit<SuggestionRow, "state"> & { state: SuggestionState }>(
      this.tx,
      sql`select ps.rate_plan_id as "ratePlanId", ps.property_id as "propertyId", ps.date::text as date, ps.state, ps.price_minor as "priceMinor",
          ps.current_minor as "currentMinor", ps.min_stay as "minStay", ps.rail, ps.steps, ps.baseline_minor as "baselineMinor", ps.applied, ps.computed_at::text as "computedAt"
        from price_suggestion ps join smart_pricing sp on sp.rate_plan_id = ps.rate_plan_id and sp.mode <> 'off'
          join property p on p.id = ps.property_id
        where ${f.nowIso ? sql`ps.date >= ${todayThere(f.nowIso)}` : sql`true`}
          ${f.from ? sql`and ps.date >= ${f.from}` : sql``} ${f.to ? sql`and ps.date <= ${f.to}` : sql``}
          ${f.propertyIds ? sql`and ps.property_id in (${list(f.propertyIds)})` : sql``}
          ${f.ratePlanIds ? sql`and ps.rate_plan_id in (${list(f.ratePlanIds)})` : sql``}
          ${f.states ? sql`and ps.state in (${list(f.states)})` : sql``}
        order by ps.date, ps.rate_plan_id ${f.limit ? sql`limit ${f.limit}` : sql``}`,
    );
    return rows;
  }

  /**
   * Totals per plan from today on, for the portfolio page, the calendar's button and Today. Today is
   * each place's own.
   */
  async totals(nowIso: string): Promise<Map<string, SmartPlanTotals>> {
    const today = todayThere(nowIso);
    const rows = await rawRows<Record<string, string | number | null> & { ratePlanId: string }>(
      this.tx,
      sql`select ps.rate_plan_id as "ratePlanId",
          count(*) filter (where ps.state = 'open')::int as open,
          count(*) filter (where ps.state = 'open' and ps.price_minor > ps.current_minor)::int as up,
          count(*) filter (where ps.state = 'open' and ps.price_minor < ps.current_minor)::int as down,
          coalesce(sum(ps.price_minor - ps.current_minor) filter (where ps.state = 'open'), 0)::bigint as value,
          count(*) filter (where ps.state = 'hand')::int as hand,
          count(*) filter (where ps.state in ('open', 'applied', 'steady') and ps.rail = 'floor')::int as floor,
          count(*) filter (where ps.state in ('open', 'applied', 'steady') and ps.rail = 'ceiling')::int as ceiling,
          count(*) filter (where ps.state = 'applied')::int as applied,
          round(avg(ps.current_minor) filter (where ps.date < ${today} + 30))::bigint as now,
          round(avg(case when ps.state = 'hand' then ps.current_minor else ps.price_minor end) filter (where ps.date < ${today} + 30))::bigint as suggested
        from price_suggestion ps join smart_pricing sp on sp.rate_plan_id = ps.rate_plan_id and sp.mode <> 'off'
          join property p on p.id = sp.property_id
        where ps.date >= ${today} group by ps.rate_plan_id`,
    );
    const n = (v: string | number | null | undefined) => Number(v ?? 0);
    return new Map(
      rows.map((r) => [
        r.ratePlanId,
        {
          ratePlanId: r.ratePlanId,
          open: n(r["open"]),
          up: n(r["up"]),
          down: n(r["down"]),
          openValueMinor: n(r["value"]),
          hand: n(r["hand"]),
          atFloor: n(r["floor"]),
          atCeiling: n(r["ceiling"]),
          applied: n(r["applied"]),
          nowMinor: r["now"] === null ? null : n(r["now"]),
          suggestedMinor: r["suggested"] === null ? null : n(r["suggested"]),
        },
      ]),
    );
  }

  /** The prices to put back when smart pricing is switched off: every unsold future night we changed. */
  async toRestore(ratePlanId: string, from: string): Promise<RateCell[]> {
    const rows = await rawRows<{ date: string; baseline: number | null; minStay: number | null }>(
      this.tx,
      sql`select ps.date::text as date, ps.baseline_minor as baseline, ps.min_stay_before as "minStay"
        from price_suggestion ps join rate_day rd on rd.rate_plan_id = ps.rate_plan_id and rd.date = ps.date and rd.source = 'smart_pricing'
        where ps.rate_plan_id = ${ratePlanId} and ps.date >= ${from} and (ps.baseline_minor is not null or ps.min_stay_before is not null)
        order by ps.date`,
    );
    return rows.map((r) => {
      const values: RestrictionValues = {};
      if (r.baseline !== null) values.rate = r.baseline;
      if (r.minStay !== null) values.minStay = r.minStay;
      return { ratePlanId, date: r.date, values };
    });
  }

  /** The outside engine that applies its own prices on this property, if one does (SP-9). */
  async outsideDriver(propertyId: string): Promise<string | null> {
    const [r] = await rawRows<{ provider: string }>(
      this.tx,
      sql`select provider from rate_import_settings where property_id = ${propertyId} and enabled and auto_apply`,
    );
    return r?.provider ?? null;
  }

  /** Whether smart pricing sets prices by itself anywhere on this property (SP-9). */
  async onAutopilot(propertyId: string): Promise<boolean> {
    const rows = await rawRows<{ one: number }>(
      this.tx,
      sql`select 1 as one from smart_pricing where property_id = ${propertyId} and mode = 'autopilot' limit 1`,
    );
    return rows.length > 0;
  }

  /** Forget what was suggested and applied from a night on (after a restore, or when switched off). */
  async forget(ratePlanId: string, from: string): Promise<void> {
    await this.tx.execute(
      sql`delete from price_suggestion where rate_plan_id = ${ratePlanId} and date >= ${from}`,
    );
  }

  /**
   * Nights sold at a price of ours, each with the price in force when it was booked and the
   * price it replaced: the ground "what it earned" stands on.
   */
  async sold(
    f: { ratePlanIds?: readonly string[] } = {},
  ): Promise<Array<PricedNight & { ratePlanId: string }>> {
    if (f.ratePlanIds?.length === 0) return [];
    const rows = await rawRows<{
      ratePlanId: string;
      date: string;
      baseline: number | null;
      applied: Array<{ at: string; minor: number }>;
      bookedAt: string;
    }>(
      this.tx,
      sql`select ps.rate_plan_id as "ratePlanId", ps.date::text as date, ps.baseline_minor as baseline, ps.applied, ${BOOKED_AT_ISO} as "bookedAt"
        from price_suggestion ps join rate_plan rp on rp.id = ps.rate_plan_id
        join booking_room_day x on x.room_type_id = rp.room_type_id and x.date = ps.date and x.status = 'confirmed'
        join booking_room br on br.id = x.booking_room_id join booking b on b.id = br.booking_id and b.status <> 'cancelled'
        where jsonb_array_length(ps.applied) > 0 ${f.ratePlanIds ? sql`and ps.rate_plan_id in (${list(f.ratePlanIds)})` : sql``}`,
    );
    const out: Array<PricedNight & { ratePlanId: string }> = [];
    for (const r of rows) {
      const booked = Date.parse(r.bookedAt);
      const inForce = [...r.applied].reverse().find((a) => Date.parse(a.at) <= booked);
      if (inForce)
        out.push({
          ratePlanId: r.ratePlanId,
          date: r.date,
          baselineMinor: r.baseline,
          priceMinor: inForce.minor,
          soldAfter: 1,
        });
    }
    return out;
  }
}
