import { AUTOMATED_RATE_SOURCES, type DerivedOption } from "@pms/core";
import { DrizzleRateImportRepository, rawRows, sql, type RateImportSettings } from "@pms/db";
import { listingToday } from "./portfolio-day";
import { planNames } from "./rate-file";
import type { ActorCtx } from "./with-permission";

/** A rate plan on the page of the price settings, with what it costs tonight and who said so. */
export interface PricedPlan {
  id: string;
  title: string;
  room: string;
  /** The plan it follows, where it has no prices of its own. */
  parentTitle: string | null;
  derivedOption: DerivedOption | null;
  todayRate: number | null;
  todaySource: string | null;
  /** Tonight's price is outside the limits. */
  outside: boolean;
}

/** Where a listing's prices come from, within which limits, and what is outside them (spec 06 §6.5b). */
export interface PriceSettings {
  title: string;
  currency: string;
  timezone: string;
  /** The day it is at the listing. */
  today: string;
  settings: RateImportSettings;
  /** The plans that take prices, by the names a host tells them apart with. */
  ratePlans: Array<{ id: string; title: string }>;
  plans: PricedPlan[];
  lastImport: { at: string; cellCount: number } | null;
  /** Coming nights somebody priced by hand. */
  byHand: number;
  /** The first coming nights whose price is outside the limits. */
  outside: Array<{ date: string; plan: string; rate: number; limit: number; low: boolean }>;
}

export async function readPriceSettings(
  ctx: ActorCtx,
  propertyId: string,
): Promise<PriceSettings | null> {
  const [property] = await rawRows<{ title: string; currency: string; timezone: string }>(
    ctx.tx,
    sql`select title, currency, timezone from property where id = ${propertyId} and archived_at is null`,
  );
  if (!property) return null;
  const today = await listingToday(ctx, propertyId);
  const settings = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
  const floor = settings.guardRails.floorMinor ?? null;
  const ceiling = settings.guardRails.ceilingMinor ?? null;
  const tooLow = (rate: number): boolean => floor !== null && rate < floor;
  const tooHigh = (rate: number): boolean => ceiling !== null && rate > ceiling;

  const plans = await rawRows<Omit<PricedPlan, "outside">>(
    ctx.tx,
    sql`select rp.id, rp.title, rt.title as room, parent.title as "parentTitle", rp.derived_option as "derivedOption",
        (rd.values->>'rate')::bigint as "todayRate", rd.source as "todaySource"
      from rate_plan rp join room_type rt on rt.id = rp.room_type_id
      left join rate_plan parent on parent.id = rp.parent_rate_plan_id
      left join rate_day rd on rd.rate_plan_id = rp.id and rd.date = ${today}
      where rp.property_id = ${propertyId} and rp.archived_at is null
      order by rt.title, (rp.parent_rate_plan_id is not null), rp.title`,
  );
  const [last] = await rawRows<{ at: string; cellCount: number }>(
    ctx.tx,
    sql`select created_at::text as at, cell_count as "cellCount" from bulk_operation
      where property_id = ${propertyId} and input->>'kind' = 'rate_import' and state = 'applied'
      order by created_at desc limit 1`,
  );
  // plans that follow another one are priced through it
  const ownNights = sql`rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
      where rd.property_id = ${propertyId} and rp.parent_rate_plan_id is null and rd.date >= ${today}`;
  const automated = sql.join(
    AUTOMATED_RATE_SOURCES.map((s) => sql`${s}`),
    sql`, `,
  );
  const [hand] = await rawRows<{ n: number }>(
    ctx.tx,
    sql`select count(*)::int as n from ${ownNights} and rd.source not in (${automated})`,
  );
  const rate = sql`(rd.values->>'rate')::bigint`;
  const outside = await rawRows<{ date: string; plan: string; rate: number }>(
    ctx.tx,
    sql`select rd.date::text as date, rp.id as plan, ${rate} as rate from ${ownNights}
      and (${rate} < ${floor}::bigint or ${rate} > ${ceiling}::bigint)
      order by rd.date, rp.title limit 12`,
  );
  const names = planNames(plans);
  return {
    ...property,
    today,
    settings,
    ratePlans: plans
      .filter((p) => p.parentTitle === null)
      .map((p) => ({ id: p.id, title: names.get(p.id)! })),
    plans: plans.map((p) => ({
      ...p,
      outside:
        p.parentTitle === null &&
        p.todayRate !== null &&
        (tooLow(p.todayRate) || tooHigh(p.todayRate)),
    })),
    lastImport: last ?? null,
    byHand: hand?.n ?? 0,
    outside: outside.map((o) => {
      const low = tooLow(o.rate);
      return { ...o, plan: names.get(o.plan) ?? "", low, limit: (low ? floor : ceiling)! };
    }),
  };
}
