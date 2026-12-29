import { sql } from "drizzle-orm";
import type { RestrictionValues, SyncState } from "@pms/core";
import { isoAt, rawRows, type Tx } from "../tenant.js";
import {
  DrizzlePriceHistoryRepository,
  whoIs,
  type ChangedBy,
  type NightChangeRow,
} from "./price-history.js";

/** Everything behind one price on the calendar (spec 06 CAL-8): where it is, and how it got there. */
export interface NightDetails {
  ratePlanId: string;
  propertyId: string;
  date: string;
  currency: string;
  country: string | null;
  timezone: string;
  values: RestrictionValues;
  /** Goes up with every write, so an edit can say which state of the night it was made on (CAL-5). */
  version: number;
  sync: SyncState | null;
  syncedAt: string | null;
  /** A plan that follows another one: its price moves when that plan's does. */
  follows: string | null;
  /** The last write, whatever it changed: all there is to tell about one older than the history. */
  last: { source: string; by: ChangedBy | null; at: string } | null;
  /** Newest first. */
  history: NightChangeRow[];
}

/** Changes read for one night: more than anyone scrolls through. */
const HISTORY_LIMIT = 30;

export async function loadNight(
  tx: Tx,
  orgId: string,
  ratePlanId: string,
  date: string,
): Promise<NightDetails | null> {
  const [plan] = await rawRows<Omit<NightDetails, "ratePlanId" | "date" | "history">>(
    tx,
    sql`select rp.property_id as "propertyId", p.currency, upper(nullif(p.address->>'country', '')) as country,
        p.timezone, parent.title as follows, coalesce(rd.values, '{}'::jsonb) as values,
        coalesce(rd.version, 0) as version, rd.sync_state as sync, ${isoAt(sql`rd.synced_at`)} as "syncedAt",
        case when rd.date is not null then jsonb_build_object('source', rd.source,
          'by', ${whoIs(sql`rd.updated_by`)}, 'at', ${isoAt(sql`rd.updated_at`)}) end as last
      from rate_plan rp join property p on p.id = rp.property_id
      left join rate_plan parent on parent.id = rp.parent_rate_plan_id
      left join rate_day rd on rd.rate_plan_id = rp.id and rd.date = ${date}
      where rp.id = ${ratePlanId}`,
  );
  if (!plan) return null;
  const history = await new DrizzlePriceHistoryRepository(tx, orgId).ofNight(
    ratePlanId,
    date,
    HISTORY_LIMIT,
  );
  return { ...plan, ratePlanId, date, history };
}
