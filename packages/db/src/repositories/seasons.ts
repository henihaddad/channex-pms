import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { SeasonRange, YearNight } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { WHY_BLOCKED } from "./calendar-links.js";
import { roomsPerNight } from "./inventory.js";

export interface SeasonRow {
  id: string;
  /** null: an organization-wide season every property shares. */
  propertyId: string | null;
  name: string;
  ranges: SeasonRange[];
  colour: string;
  /** What smart pricing adds or takes off on these nights, basis points; null: what it learned. */
  upliftBps: number | null;
}

/** Seasons (spec 06 §6.6): a property's own and the organization's shared ones. */
export class DrizzleSeasonRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async list(propertyId: string): Promise<SeasonRow[]> {
    const rows = await this.tx
      .select()
      .from(s.season)
      .where(or(eq(s.season.propertyId, propertyId), isNull(s.season.propertyId)));
    return rows
      .map((r) => ({
        id: r.id,
        propertyId: r.propertyId,
        name: r.name,
        ranges: [...r.dateRanges].sort((a, b) => (a.from < b.from ? -1 : 1)),
        colour: r.colour,
        upliftBps: r.upliftBps,
      }))
      .sort((a, b) => ((a.ranges[0]?.from ?? "") < (b.ranges[0]?.from ?? "") ? -1 : 1));
  }

  async add(row: SeasonRow): Promise<void> {
    await this.tx.insert(s.season).values({
      id: row.id,
      orgId: this.orgId,
      propertyId: row.propertyId,
      name: row.name.trim(),
      dateRanges: row.ranges,
      colour: row.colour,
      upliftBps: row.upliftBps,
    });
  }

  async remove(id: string, propertyId: string): Promise<void> {
    await this.tx
      .delete(s.season)
      .where(and(eq(s.season.id, id), eq(s.season.propertyId, propertyId)));
  }
}

/**
 * One listing's year, night by night (spec 06 §6.2 year view): sellable units after blocks,
 * units booked, and its base plan's price, minimum stay and stop-sell. Two scans over the
 * range, not one query per night.
 */
export async function loadYearNights(
  tx: Tx,
  propertyId: string,
  from: string,
  to: string,
): Promise<{
  nights: YearNight[];
  revenueMinor: number;
  blocked: Array<{ reason: string; nights: number }>;
  ratePlanTitle: string | null;
}> {
  const [plan] = await rawRows<{ id: string; title: string }>(
    tx,
    sql`select id, title from rate_plan where property_id = ${propertyId} and archived_at is null and parent_rate_plan_id is null order by created_at, id limit 1`,
  );
  const rows = await rawRows<{
    date: string;
    sellable: number;
    booked: number;
    amount: string | number;
    rate: string | number | null;
    min_stay: number | null;
    closed: boolean | null;
  }>(
    tx,
    sql`with ${roomsPerNight({ where: sql`p.id = ${propertyId}`, from, to, closed: "all" })},
      bk as (select brd.date, sum(coalesce(w.rooms, 1))::int as n, coalesce(sum(brd.amount_minor), 0)::bigint as amount
        from booking_room_day brd join booking_room br on br.id = brd.booking_room_id join booking b on b.id = br.booking_id left join whole w on w.id = brd.room_type_id
        where brd.property_id = ${propertyId} and b.status <> 'cancelled' and brd.date between ${from} and ${to} group by brd.date),
      rd as (select date, (values->>'rate')::bigint as rate, (values->>'minStay')::int as min_stay, coalesce((values->>'stopSell')::boolean, false) as closed
        from rate_day where rate_plan_id = ${plan?.id ?? null} and date between ${from} and ${to})
      select r.date::text as date, r.available as sellable, coalesce(bk.n, 0) as booked, coalesce(bk.amount, 0) as amount,
        rd.rate, rd.min_stay, rd.closed
      from rooms r left join bk on bk.date = r.date left join rd on rd.date = r.date
      order by r.date`,
  );
  // nights a guest of a linked site has are nobody's to book here either, but they are not closed
  const blocked = await rawRows<{ reason: string; nights: number }>(
    tx,
    sql`select ${WHY_BLOCKED} as reason,
        sum(least(b.date_to, ${to}::date + 1) - greatest(b.date_from, ${from}::date))::int as nights
      from unit_block b left join calendar_link_entry e on e.block_id = b.id
      where b.property_id = ${propertyId} and b.cancelled_at is null and b.date_to > ${from} and b.date_from <= ${to}
      group by 1 order by 2 desc`,
  );
  let revenueMinor = 0;
  const nights: YearNight[] = rows.map((r) => {
    revenueMinor += Number(r.amount);
    return {
      date: r.date,
      sellable: r.sellable,
      booked: r.booked,
      ...(r.rate === null ? {} : { rateMinor: Number(r.rate) }),
      ...(r.min_stay === null ? {} : { minStay: r.min_stay }),
      ...(r.closed ? { closed: true } : {}),
    };
  });
  return { nights, revenueMinor, blocked, ratePlanTitle: plan?.title ?? null };
}
