import { sql } from "drizzle-orm";
import { nightHistory, type NightChange, type RestrictionValues, type SyncState } from "@pms/core";
import { rawRows, type Tx } from "../tenant.js";

/** Everything behind one price on the calendar (spec 06 CAL-8): where it is, and how it got there. */
export interface NightDetails {
  ratePlanId: string;
  propertyId: string;
  date: string;
  currency: string;
  country: string | null;
  values: RestrictionValues;
  sync: SyncState | null;
  syncedAt: string | null;
  /** A plan that follows another one: its price moves when that plan's does. */
  follows: string | null;
  /** Newest first. */
  history: NightChange[];
}

/** Operations looked at for one night: far more than anyone scrolls through. */
const HISTORY_LIMIT = 30;

export async function loadNight(
  tx: Tx,
  ratePlanId: string,
  date: string,
): Promise<NightDetails | null> {
  const [plan] = await rawRows<{
    propertyId: string;
    currency: string;
    country: string | null;
    parentId: string | null;
    parentTitle: string | null;
    values: RestrictionValues | null;
    sync: SyncState | null;
    syncedAt: string | null;
    parentValues: RestrictionValues | null;
  }>(
    tx,
    sql`select rp.property_id as "propertyId", p.currency, upper(nullif(p.address->>'country', '')) as country,
        rp.parent_rate_plan_id as "parentId", parent.title as "parentTitle",
        rd.values, rd.sync_state as sync, rd.synced_at as "syncedAt", pd.values as "parentValues"
      from rate_plan rp join property p on p.id = rp.property_id
      left join rate_plan parent on parent.id = rp.parent_rate_plan_id
      left join rate_day rd on rd.rate_plan_id = rp.id and rd.date = ${date}
      left join rate_day pd on pd.rate_plan_id = rp.parent_rate_plan_id and pd.date = ${date}
      where rp.id = ${ratePlanId}`,
  );
  if (!plan) return null;
  // a plan that follows another one is never written itself: its story is the other plan's
  const written = plan.parentId ?? ratePlanId;
  const cell = JSON.stringify([{ ratePlanId: written, date }]);
  const operations = await rawRows<{
    at: string;
    by: string | null;
    input: unknown;
    before: RestrictionValues;
  }>(
    tx,
    sql`select o.created_at as at, u.name as by, o.input - 'edits' - 'rows' as input,
        (select c->'values' from jsonb_array_elements(o.inverse) c where c->>'ratePlanId' = ${written} and c->>'date' = ${date} limit 1) as before
      from bulk_operation o left join "user" u on u.id = o.created_by
      where o.property_id = ${plan.propertyId} and o.inverse @> ${cell}::jsonb
      order by o.created_at desc limit ${HISTORY_LIMIT}`,
  );
  return {
    ratePlanId,
    propertyId: plan.propertyId,
    date,
    currency: plan.currency,
    country: plan.country,
    values: plan.values ?? {},
    sync: plan.sync,
    syncedAt: plan.syncedAt,
    follows: plan.parentTitle,
    history: nightHistory(
      (plan.parentId ? plan.parentValues : plan.values) ?? {},
      operations.map((o) => ({ ...o, at: new Date(o.at).toISOString(), before: o.before ?? {} })),
    ),
  };
}
