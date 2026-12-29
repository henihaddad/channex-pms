import { sql, type SQL } from "drizzle-orm";
import { Id, type CellChange } from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";

/** Somebody with an account, or an API key (an assistant, a script) that acts for the host. */
export interface ChangedBy {
  name: string;
  kind: "person" | "key";
}

/** One change of one night, with the write it was a part of (spec 06 CAL-8). */
export interface NightChangeRow {
  id: string;
  /** Like `rate_day.source`: manual, bulk, undo, put_back, smart_pricing, derived… */
  source: string;
  /** Null when the product did it by itself. */
  by: ChangedBy | null;
  /** ISO instant, UTC. */
  at: string;
  change: CellChange;
  /** Every night the same write moved, this one among them. */
  firstNight: string;
  lastNight: string;
  nightCount: number;
}

/** A stored id as a name to read: whoever has the account, or the key. Null when it was nobody. */
export const whoIs = (id: SQL): SQL => {
  const uuid = sql`substring(${id} from '^[0-9a-f-]{36}$')::uuid`;
  return sql`coalesce(
    (select jsonb_build_object('name', u.name, 'kind', 'person') from "user" u where u.id = ${uuid}),
    (select jsonb_build_object('name', sa.name, 'kind', 'key') from service_account sa where sa.id = ${uuid}))`;
};

/** What happened to the price and the stay rules of a night, and who or what did it (CAL-8). */
export class DrizzlePriceHistoryRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** One row for each rate plan of one write. Nothing that moved, nothing written down. */
  async record(
    write: { propertyId: string; source: string; changedBy: string | null },
    changes: ReadonlyArray<{ ratePlanId: string; date: string; change: CellChange }>,
  ): Promise<void> {
    const plans = new Map<string, Record<string, CellChange>>();
    for (const c of changes)
      plans.set(c.ratePlanId, { ...plans.get(c.ratePlanId), [c.date]: c.change });
    if (plans.size === 0) return;
    await this.tx.insert(s.rateChange).values(
      [...plans].map(([ratePlanId, nights]) => {
        const dates = Object.keys(nights).sort();
        return {
          id: Id.next(),
          orgId: this.orgId,
          propertyId: write.propertyId,
          ratePlanId,
          source: write.source,
          changedBy: write.changedBy,
          firstNight: dates[0]!,
          lastNight: dates.at(-1)!,
          nightCount: dates.length,
          nights,
        };
      }),
    );
  }

  /** The changes of one night, the last one first. */
  async ofNight(ratePlanId: string, date: string, limit: number): Promise<NightChangeRow[]> {
    return rawRows<NightChangeRow>(
      this.tx,
      sql`select c.id, c.source, ${whoIs(sql`c.changed_by`)} as by, ${isoAt(sql`c.changed_at`)} as at,
            c.nights -> ${date}::text as change, c.first_night::text as "firstNight",
            c.last_night::text as "lastNight", c.night_count as "nightCount"
          from rate_change c
          where c.rate_plan_id = ${ratePlanId} and ${date}::date between c.first_night and c.last_night
            and jsonb_exists(c.nights, ${date}::text)
          order by c.changed_at desc, c.id desc limit ${limit}`,
    );
  }

  /** Whole writes with every night they moved, to take them back. */
  async writes(ids: readonly string[]): Promise<WholeWrite[]> {
    if (ids.length === 0) return [];
    return rawRows<WholeWrite>(
      this.tx,
      sql`select c.id, c.property_id as "propertyId", c.rate_plan_id as "ratePlanId",
            parent.title as follows, c.nights
          from rate_change c join rate_plan rp on rp.id = c.rate_plan_id
            left join rate_plan parent on parent.id = rp.parent_rate_plan_id
          where c.id = any(${uuids(ids)})`,
    );
  }
}

export interface WholeWrite {
  id: string;
  propertyId: string;
  ratePlanId: string;
  /** The rate this one's prices follow now: they are put back there. */
  follows: string | null;
  nights: Record<string, CellChange>;
}

/** Changes from before `beforeIso` go (spec 13 §13.4). Says how many there were. */
export async function forgetPriceChanges(tx: Tx, beforeIso: string): Promise<number> {
  const [r] = await rawRows<{ n: number }>(
    tx,
    sql`with old as (delete from rate_change where changed_at < ${beforeIso} returning 1)
        select count(*)::int as n from old`,
  );
  return r?.n ?? 0;
}
