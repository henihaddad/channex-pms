import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  parsePricingDefaults,
  roundingStep,
  Money,
  type PricingGuardRails,
  type PricingRule,
  type RestrictionValues,
  type RuleBasis,
  type RuleCell,
  type SmartPricingMode,
} from "@pms/core";
import * as s from "../schema/index.js";
import type { YieldSummary } from "../schema/pricing.js";
import { rawRows, type Tx } from "../tenant.js";
import { DrizzleAriStore } from "./ari.js";
import { WHOLES } from "./inventory.js";

export type { YieldSummary } from "../schema/pricing.js";

export interface YieldSettings {
  propertyId: string;
  mode: SmartPricingMode;
  /** Null: a price set by hand is never touched. */
  holdHours: number | null;
  dueAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  summary: YieldSummary | null;
}

export const DEFAULT_YIELD: Omit<YieldSettings, "propertyId"> = {
  mode: "off",
  holdHours: 48,
  dueAt: null,
  lastRunAt: null,
  lastError: null,
  summary: null,
};

/** A base rate plan the rules price; derived plans follow it (spec 06 §6.1). */
export interface YieldPlan {
  id: string;
  propertyId: string;
  roomTypeId: string;
  title: string;
  floorMinor: number | null;
  ceilingMinor: number | null;
}

export interface YieldProperty {
  id: string;
  title: string;
  currency: string;
  timezone: string;
  /** draft|syncing|live|suspended */
  state: string;
  /** Lower case, for comparing; null without an address. */
  city: string | null;
  /** The property's own rounding (spec 06 §6.6) as a step in minor units. */
  roundTo: number;
  /** Property-wide limits; a plan's own floor and ceiling win over them. */
  rails: PricingGuardRails;
}

export interface YieldCell extends RuleCell {
  version: number;
  source: string;
  updatedAt: string;
}

export interface RoomNight {
  propertyId: string;
  roomTypeId: string;
  date: string;
  sellable: number;
  booked: number;
  /** Gone because the place was sold or closed another way (spec 06 §6.2a). */
  taken: number;
  /** Another way to sell rooms of the same property: no room of its own when a house is added up. */
  isWhole: boolean;
  /** Null when the calendar has no such night yet. */
  available: number | null;
}

/** One time the rules wrote prices on a listing. */
export interface YieldRunRecord {
  id: string;
  propertyId: string;
  title: string;
  nights: number;
  state: string;
  at: string;
  rules: Array<{ id: string; version: number; name: string }>;
  /** A person pressed "apply"; otherwise the schedule ran it. */
  byPerson: boolean;
}

const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );

/**
 * Rooms and bookings per room type and night, for the listings `where` picks. A unit that is
 * blocked or out of order cannot be sold, whatever the number of reasons (same rule as
 * `inventoryUse`). One whose place was sold another way is as full as one that was booked: that is
 * what a price rule wants to know.
 */
const roomNights = (where: ReturnType<typeof sql>, from: string, to: string) => sql`${WHOLES},
  rt as (select r.id, r.property_id, r.count_of_rooms from room_type r join property p on p.id = r.property_id
    where r.archived_at is null and p.archived_at is null and p.state <> 'archived' and ${where}),
  d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as date),
  bk as (select brd.room_type_id, brd.date, count(*)::int as n from booking_room_day brd
    where brd.property_id in (select property_id from rt) and brd.status = 'confirmed' and brd.date between ${from} and ${to} group by 1, 2),
  bl as (select room_type_id, date, count(*)::int as n from (
      select b.room_type_id, g::date as date, coalesce(b.unit_id, b.id) as taken from unit_block b
        cross join lateral generate_series(greatest(b.date_from, ${from}::date), least(b.date_to - 1, ${to}::date), interval '1 day') g
        where b.property_id in (select property_id from rt) and b.reduces_availability and b.cancelled_at is null and b.date_from <= ${to} and b.date_to > ${from}
      union
      select u.room_type_id, d.date, u.id from unit u cross join d
        where u.room_type_id in (select id from rt) and u.status = 'out_of_order' and u.archived_at is null
    ) taken group by 1, 2),
  nights as (select rt.property_id, rt.id as room_type_id, d.date, rt.id in (select id from whole) as is_whole,
      greatest(rt.count_of_rooms - coalesce(bl.n, 0), 0)::int as sellable, coalesce(bk.n, 0)::int as booked,
      a.available, coalesce(a.taken, 0)::int as taken
    from rt cross join d
    left join availability_day a on a.room_type_id = rt.id and a.date = d.date
    left join bk on bk.room_type_id = rt.id and bk.date = d.date
    left join bl on bl.room_type_id = rt.id and bl.date = d.date)`;

/** Smart pricing rules, their switch per listing, and what a run needs to read (spec 06 §6.5). */
export class DrizzleYieldRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- rules ------------------------------------------------------------------------------

  async rules(): Promise<PricingRule[]> {
    const rows = await this.tx
      .select()
      .from(s.yieldRule)
      .where(isNull(s.yieldRule.archivedAt))
      .orderBy(asc(s.yieldRule.position), asc(s.yieldRule.createdAt), asc(s.yieldRule.id));
    return rows.map(toRule);
  }

  async rule(id: string): Promise<PricingRule | null> {
    const [r] = await this.tx
      .select()
      .from(s.yieldRule)
      .where(and(eq(s.yieldRule.id, id), isNull(s.yieldRule.archivedAt)))
      .limit(1);
    return r ? toRule(r) : null;
  }

  async insertRule(
    rule: Pick<PricingRule, "id" | "name" | "condition" | "action" | "propertyIds">,
    createdBy?: string,
  ): Promise<void> {
    await this.tx.insert(s.yieldRule).values({
      id: rule.id,
      orgId: this.orgId,
      name: rule.name.trim(),
      condition: rule.condition,
      action: rule.action,
      propertyIds: rule.propertyIds ? [...rule.propertyIds] : null,
      position: sql`(select coalesce(max(position), 0) + 1 from yield_rule)`,
      createdBy: createdBy ?? null,
    });
  }

  /** A new version: prices set before keep naming the one that set them (YR-7). */
  async updateRule(
    rule: Pick<PricingRule, "id" | "name" | "condition" | "action" | "propertyIds">,
  ): Promise<boolean> {
    const r = await this.tx
      .update(s.yieldRule)
      .set({
        name: rule.name.trim(),
        condition: rule.condition,
        action: rule.action,
        propertyIds: rule.propertyIds ? [...rule.propertyIds] : null,
        version: sql`${s.yieldRule.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(s.yieldRule.id, rule.id), isNull(s.yieldRule.archivedAt)))
      .returning({ id: s.yieldRule.id });
    return r.length > 0;
  }

  async setRuleEnabled(id: string, enabled: boolean): Promise<boolean> {
    const r = await this.tx
      .update(s.yieldRule)
      .set({ enabled, updatedAt: sql`now()` })
      .where(and(eq(s.yieldRule.id, id), isNull(s.yieldRule.archivedAt)))
      .returning({ id: s.yieldRule.id });
    return r.length > 0;
  }

  async archiveRule(id: string): Promise<boolean> {
    const r = await this.tx
      .update(s.yieldRule)
      .set({ archivedAt: sql`now()`, enabled: false, updatedAt: sql`now()` })
      .where(and(eq(s.yieldRule.id, id), isNull(s.yieldRule.archivedAt)))
      .returning({ id: s.yieldRule.id });
    return r.length > 0;
  }

  // ---- the switch per listing ----------------------------------------------------------------

  async settings(propertyIds?: readonly string[]): Promise<Map<string, YieldSettings>> {
    const rows = await this.tx
      .select()
      .from(s.yieldSettings)
      .where(propertyIds ? inArray(s.yieldSettings.propertyId, [...propertyIds]) : undefined);
    return new Map(
      rows.map((r) => [
        r.propertyId,
        {
          propertyId: r.propertyId,
          mode: r.mode as SmartPricingMode,
          holdHours: r.holdHours,
          dueAt: r.dueAt,
          lastRunAt: r.lastRunAt,
          lastError: r.lastError,
          summary: r.summary ?? null,
        },
      ]),
    );
  }

  async setMode(propertyIds: readonly string[], mode: SmartPricingMode): Promise<void> {
    if (propertyIds.length === 0) return;
    await this.tx
      .insert(s.yieldSettings)
      .values(propertyIds.map((propertyId) => ({ propertyId, orgId: this.orgId, mode })))
      .onConflictDoUpdate({
        target: s.yieldSettings.propertyId,
        set: {
          mode,
          dueAt: sql`clock_timestamp()`,
          summary: null,
          lastError: null,
          updatedAt: sql`now()`,
        },
      });
  }

  async setHoldHours(propertyIds: readonly string[], holdHours: number | null): Promise<void> {
    if (propertyIds.length === 0) return;
    await this.tx
      .insert(s.yieldSettings)
      .values(propertyIds.map((propertyId) => ({ propertyId, orgId: this.orgId, holdHours })))
      .onConflictDoUpdate({
        target: s.yieldSettings.propertyId,
        set: { holdHours, dueAt: sql`clock_timestamp()`, updatedAt: sql`now()` },
      });
  }

  /** Every listing whose rules run: a rule or a setting they all share has changed. */
  async markAllDue(): Promise<void> {
    await this.tx.execute(
      sql`update yield_settings set due_at = clock_timestamp() where mode <> 'off'`,
    );
  }

  async markDue(propertyIds: readonly string[]): Promise<void> {
    if (propertyIds.length === 0) return;
    await this.tx.execute(
      sql`update yield_settings set due_at = clock_timestamp() where mode <> 'off' and property_id in (${idList(propertyIds)})`,
    );
  }

  async setPriceLimits(
    ratePlanId: string,
    limits: { floorMinor: number | null; ceilingMinor: number | null },
  ): Promise<void> {
    await this.tx
      .update(s.ratePlan)
      .set({ ...limits, updatedAt: sql`now()` })
      .where(eq(s.ratePlan.id, ratePlanId));
  }

  /**
   * One run at a time per listing: false when another holds it, unless the caller `waits` for it.
   * Taken without touching a row, so a person editing the calendar never waits for a run.
   */
  async lock(propertyId: string, wait = false): Promise<boolean> {
    const key = sql`hashtextextended(${`yield:${propertyId}`}, 0)`;
    if (wait) {
      await this.tx.execute(sql`select pg_advisory_xact_lock(${key})`);
      return true;
    }
    const [r] = await rawRows<{ ok: boolean }>(
      this.tx,
      sql`select pg_try_advisory_xact_lock(${key}) as ok`,
    );
    return r?.ok ?? false;
  }

  /**
   * `seenDueAt` is what the run read when it started: a change that came in while it worked stays
   * due for the next one.
   */
  async recordRun(
    propertyId: string,
    run: {
      at: string;
      seenDueAt: string | null;
      error?: string | null;
      summary?: YieldSummary | null;
    },
  ): Promise<void> {
    await this.tx
      .execute(sql`update yield_settings set last_run_at = ${run.at}, last_error = ${run.error ?? null},
        summary = ${run.summary ? sql`${JSON.stringify(run.summary)}::jsonb` : sql`null`},
        due_at = case when due_at is not distinct from ${run.seenDueAt}::timestamptz then null else due_at end
      where property_id = ${propertyId}`);
  }

  // ---- what a run reads ------------------------------------------------------------------------

  /** The given listings, or every active one of the organization. */
  async properties(propertyIds?: readonly string[]): Promise<YieldProperty[]> {
    if (propertyIds?.length === 0) return [];
    const rows = await rawRows<{
      id: string;
      title: string;
      currency: string;
      timezone: string;
      state: string;
      city: string | null;
      pricing: unknown;
      floor: number | null;
      ceiling: number | null;
      max_change: number | null;
    }>(
      this.tx,
      sql`select p.id, p.title, p.currency, p.timezone, p.state, nullif(lower(btrim(p.address->>'city')), '') as city, p.settings->'pricing' as pricing,
          i.floor_minor as floor, i.ceiling_minor as ceiling, i.max_change_bps as max_change
        from property p left join rate_import_settings i on i.property_id = p.id
        where ${propertyIds ? sql`p.id in (${idList(propertyIds)}) and` : sql``} p.archived_at is null and p.state <> 'archived' order by p.title, p.id`,
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      currency: r.currency,
      timezone: r.timezone,
      state: r.state,
      city: r.city,
      roundTo: roundingStep(parsePricingDefaults(r.pricing).rounding, Money.exponent(r.currency)),
      rails: { floorMinor: r.floor, ceilingMinor: r.ceiling, maxChangeBps: r.max_change },
    }));
  }

  async plans(propertyIds: readonly string[]): Promise<YieldPlan[]> {
    if (propertyIds.length === 0) return [];
    return rawRows<YieldPlan>(
      this.tx,
      sql`select id, property_id as "propertyId", room_type_id as "roomTypeId", title, floor_minor as "floorMinor", ceiling_minor as "ceilingMinor"
        from rate_plan where property_id in (${idList(propertyIds)}) and archived_at is null and parent_rate_plan_id is null
        order by created_at, id`,
    );
  }

  async cells(ratePlanIds: readonly string[], from: string, to: string): Promise<YieldCell[]> {
    if (ratePlanIds.length === 0) return [];
    const rows = await rawRows<{
      ratePlanId: string;
      date: string;
      values: RestrictionValues;
      basis: RuleBasis | null;
      version: number;
      source: string;
      updatedAt: string;
    }>(
      this.tx,
      sql`select rate_plan_id as "ratePlanId", date::text as date, values, rules as basis, version, source, updated_at::text as "updatedAt"
        from rate_day where rate_plan_id in (${idList(ratePlanIds)}) and date between ${from} and ${to} order by rate_plan_id, date`,
    );
    return rows;
  }

  /** Rooms, bookings and what is left on sale, per room type and night. */
  async roomNights(propertyIds: readonly string[], from: string, to: string): Promise<RoomNight[]> {
    if (propertyIds.length === 0) return [];
    return rawRows<RoomNight>(
      this.tx,
      sql`with ${roomNights(sql`p.id in (${idList(propertyIds)})`, from, to)}
        select n.property_id as "propertyId", n.room_type_id as "roomTypeId", n.date::text as date, n.sellable, n.booked, n.taken, n.is_whole as "isWhole", n.available
        from nights n order by n.room_type_id, n.date`,
    );
  }

  /** The same, added up over every listing of the organization in each city. */
  async cityNights(
    cities: readonly string[],
    from: string,
    to: string,
  ): Promise<Map<string, Map<string, { sellable: number; booked: number }>>> {
    const out = new Map<string, Map<string, { sellable: number; booked: number }>>();
    const names = [...new Set(cities)];
    if (names.length === 0) return out;
    const rows = await rawRows<{ city: string; date: string; sellable: number; booked: number }>(
      this.tx,
      sql`with ${roomNights(sql`lower(btrim(p.address->>'city')) in (${idList(names)})`, from, to)}
        select lower(btrim(p.address->>'city')) as city, n.date::text as date, sum(n.sellable)::int as sellable, sum(least(n.booked + n.taken, n.sellable))::int as booked
        from nights n join property p on p.id = n.property_id where not n.is_whole group by 1, 2`,
    );
    for (const r of rows)
      out.set(
        r.city,
        (out.get(r.city) ?? new Map<string, { sellable: number; booked: number }>()).set(r.date, r),
      );
    return out;
  }

  /** Nights already sold, with what was paid and the listing's own day it was booked (YR-3). */
  async soldNights(
    propertyId: string,
    roomTypeId: string,
    from: string,
    to: string,
  ): Promise<Array<{ date: string; amountMinor: number; bookedOn: string }>> {
    const rows = await rawRows<{ date: string; amount: string | number; booked_on: string }>(
      this.tx,
      sql`select brd.date::text as date, brd.amount_minor as amount,
          (coalesce((select min(v.inserted_at) from booking_revision v where v.booking_id = b.id)::timestamptz, b.created_at) at time zone p.timezone)::date::text as booked_on
        from booking_room_day brd join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id join property p on p.id = brd.property_id
        where brd.property_id = ${propertyId} and brd.room_type_id = ${roomTypeId} and brd.status = 'confirmed' and brd.date between ${from} and ${to}
        order by brd.date`,
    );
    return rows.map((r) => ({
      date: r.date,
      amountMinor: Number(r.amount),
      bookedOn: r.booked_on,
    }));
  }

  /** How many nights on sale the rules price now, and by how much against the listing's own. */
  async effect(
    from: string,
  ): Promise<Map<string, { nights: number; differenceMinor: number; pinned: number }>> {
    const rows = await rawRows<{
      property_id: string;
      nights: number;
      difference: string | number | null;
      pinned: number;
    }>(
      this.tx,
      sql`select r.property_id, count(*) filter (where not coalesce((r.rules->>'pinned')::boolean, false))::int as nights,
          sum(((r.values->>'rate')::bigint - (r.rules->'base'->>'rate')::bigint)) as difference,
          count(*) filter (where coalesce((r.rules->>'pinned')::boolean, false))::int as pinned
        from rate_day r join rate_plan rp on rp.id = r.rate_plan_id and rp.archived_at is null
        join availability_day a on a.room_type_id = rp.room_type_id and a.date = r.date and a.available > 0
        where r.rules is not null and r.date >= ${from} group by r.property_id`,
    );
    return new Map(
      rows.map((r) => [
        r.property_id,
        { nights: r.nights, differenceMinor: Number(r.difference ?? 0), pinned: r.pinned },
      ]),
    );
  }

  /** Nights each rule has a part in now, by rule id: "what is this rule doing?" in one number. */
  async nightsPerRule(from: string): Promise<Map<string, number>> {
    const rows = await rawRows<{ id: string; nights: number }>(
      this.tx,
      sql`select step->>'ruleId' as id, count(*)::int as nights
        from rate_day r join rate_plan rp on rp.id = r.rate_plan_id and rp.archived_at is null
          join availability_day a on a.room_type_id = rp.room_type_id and a.date = r.date and a.available > 0
          cross join lateral jsonb_array_elements(r.rules->'steps') step
        where r.rules is not null and r.date >= ${from} group by 1`,
    );
    return new Map(rows.map((r) => [r.id, r.nights]));
  }

  /** The latest times the rules wrote prices, newest first, each one reversible. */
  async runs(limit: number, propertyId?: string): Promise<YieldRunRecord[]> {
    return rawRows<YieldRunRecord>(
      this.tx,
      sql`select b.id, b.property_id as "propertyId", p.title, b.cell_count as nights, b.state, b.created_at::text as at,
          b.input->'rules' as rules, b.created_by is not null as "byPerson"
        from bulk_operation b join property p on p.id = b.property_id
        where b.input->>'kind' = 'yield_rule' ${propertyId ? sql`and b.property_id = ${propertyId}` : sql``}
        order by b.created_at desc limit ${limit}`,
    );
  }

  // ---- what a run writes -------------------------------------------------------------------------

  /** Nights somebody changed since the run read them are left alone; returns the ones written. */
  async write(
    changes: ReadonlyArray<{
      ratePlanId: string;
      date: string;
      version: number;
      values: RestrictionValues;
      basis: RuleBasis | null;
    }>,
  ): Promise<Array<{ ratePlanId: string; date: string }>> {
    return new DrizzleAriStore(this.tx).setRuledRates(changes);
  }

  async relabel(
    cells: ReadonlyArray<{ ratePlanId: string; date: string; basis: RuleBasis | null }>,
  ): Promise<void> {
    await new DrizzleAriStore(this.tx).relabelRates(cells);
  }

  /**
   * "Keep this price": the night stays as it is, for the rules and for imported recommendations,
   * until somebody lets the rules back in, which takes effect at once. A night the rules had
   * priced remembers its own price underneath, so handing it back never prices it twice.
   */
  async pin(
    propertyId: string,
    nights: ReadonlyArray<{ ratePlanId: string; date: string }>,
    pinned: boolean,
  ): Promise<number> {
    if (nights.length === 0) return 0;
    const set = pinned
      ? sql`rules = coalesce(r.rules, '{"base": {}, "steps": []}'::jsonb) || '{"pinned": true}'::jsonb`
      : sql`rules = case when r.rules->'base' = '{}'::jsonb then null else r.rules - 'pinned' end,
          source = case when r.rules->'base' = '{}'::jsonb then 'released' else 'yield_rule' end`;
    const rows = await rawRows<{ date: string }>(
      this.tx,
      sql`update rate_day r set ${set}, updated_at = now()
        from jsonb_to_recordset(${JSON.stringify(
          nights.map((n) => ({ p: n.ratePlanId, d: n.date })),
        )}::jsonb) as x(p uuid, d date)
        where r.property_id = ${propertyId} and r.rate_plan_id = x.p and r.date = x.d
          and coalesce((r.rules->>'pinned')::boolean, false) <> ${pinned} returning r.date::text`,
    );
    return rows.length;
  }
}

function toRule(r: typeof s.yieldRule.$inferSelect): PricingRule {
  return {
    id: r.id,
    version: r.version,
    name: r.name,
    condition: r.condition,
    action: r.action,
    propertyIds: r.propertyIds ?? null,
    enabled: r.enabled,
  };
}

/**
 * Something the pricing rules read has changed on a listing: a booking, a block, a price typed by
 * hand. When a rule looks at the whole city, the neighbours are due as well. The neighbours are
 * skipped when somebody else holds them, so two bookings never wait for each other here; they run
 * at the latest when their day turns.
 */
export async function markYieldDue(tx: Tx, propertyId: string): Promise<void> {
  await tx.execute(
    sql`update yield_settings set due_at = clock_timestamp() where property_id = ${propertyId} and mode <> 'off'`,
  );
  await tx.execute(sql`
    update yield_settings y set due_at = clock_timestamp() from (
      select n.property_id from yield_settings n
        join property other on other.id = n.property_id
        join property here on here.id = ${propertyId} and here.org_id = other.org_id
          and lower(btrim(here.address->>'city')) = lower(btrim(other.address->>'city'))
        where n.mode <> 'off' and n.due_at is null and n.property_id <> ${propertyId}
          and exists (select 1 from yield_rule r where r.org_id = n.org_id and r.enabled and r.archived_at is null and r.condition->>'measure' = 'city')
        order by n.property_id for update of n skip locked
    ) peers where y.property_id = peers.property_id`);
}

/** Listings whose rules should run now, across organizations: something changed, or their day turned. */
export async function dueYieldProperties(
  tx: Tx,
  nowIso: string,
  limit = 500,
): Promise<Array<{ orgId: string; propertyId: string }>> {
  return rawRows<{ orgId: string; propertyId: string }>(
    tx,
    sql`select y.org_id as "orgId", y.property_id as "propertyId" from yield_settings y join property p on p.id = y.property_id
      where y.mode <> 'off' and p.archived_at is null and p.state not in ('archived', 'suspended')
        and (y.due_at is not null or y.last_run_at is null
          or (y.last_run_at at time zone p.timezone)::date < (${nowIso}::timestamptz at time zone p.timezone)::date)
      order by y.org_id, y.last_run_at nulls first, y.property_id limit ${limit}`,
  );
}
