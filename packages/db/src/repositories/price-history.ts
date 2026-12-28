import { sql, type SQL } from "drizzle-orm";
import {
  byCharacter,
  Id,
  type NightChange,
  type RestrictionValues,
  type SyncState,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** Somebody with an account, or an API key (an assistant, a script) that acts for the host. */
export type ChangedBy = { name: string; kind: "person" | "key" };

export type NightChangeRow = {
  id: string;
  /** Like `rate_day.source`: manual, bulk, undo, put_back, smart_pricing, derived… */
  source: string;
  /** Null when the product did it by itself. */
  by: ChangedBy | null;
  /** ISO instant, UTC. */
  at: string;
  change: NightChange;
  /** The whole write this night was a part of. */
  firstNight: string;
  lastNight: string;
  nightCount: number;
};

export type NightNow = {
  values: RestrictionValues;
  source: string;
  by: ChangedBy | null;
  at: string;
  version: number;
  sync: SyncState;
  syncedAt: string | null;
  /** Why the channels refused it, in their words. */
  problem: string | null;
};

const iso = (at: SQL) => sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** Who a stored id is, as a name to read. */
const who = (id: SQL) => sql`coalesce(
  (select jsonb_build_object('name', u.name, 'kind', 'person') from "user" u where u.id::text = ${id}),
  (select jsonb_build_object('name', sa.name, 'kind', 'key') from service_account sa where sa.id::text = ${id}))`;

/** What happened to the price and the stay rules of a night, and who or what did it (CAL-8). */
export class DrizzlePriceHistoryRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** One row per rate plan for one write; `applyRateCells` is the one caller. */
  async record(
    write: { propertyId: string; source: string; changedBy: string | null },
    changes: ReadonlyArray<{ ratePlanId: string; night: string; change: NightChange }>,
  ): Promise<void> {
    const plans = new Map<string, Record<string, NightChange>>();
    for (const c of changes) {
      const nights = plans.get(c.ratePlanId) ?? {};
      nights[c.night] = c.change;
      plans.set(c.ratePlanId, nights);
    }
    if (plans.size === 0) return;
    await this.tx.insert(s.rateChange).values(
      [...plans].map(([ratePlanId, nights]) => {
        const dates = Object.keys(nights).sort(byCharacter);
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
  async ofNight(ratePlanId: string, night: string, limit = 50): Promise<NightChangeRow[]> {
    return rawRows<NightChangeRow>(
      this.tx,
      sql`select c.id, c.source, ${who(sql`c.changed_by`)} as by, ${iso(sql`c.changed_at`)} as at,
            c.nights -> ${night} as change, c.first_night::text as "firstNight",
            c.last_night::text as "lastNight", c.night_count as "nightCount"
          from rate_change c
          where c.rate_plan_id = ${ratePlanId} and c.first_night <= ${night} and c.last_night >= ${night}
            and jsonb_exists(c.nights, ${night})
          order by c.changed_at desc, c.id desc limit ${limit}`,
    );
  }

  /** The night as it stands, with its last write: all there is to tell about an older one. */
  async now(ratePlanId: string, night: string): Promise<NightNow | null> {
    const [row] = await rawRows<NightNow>(
      this.tx,
      sql`select r.values, r.source, ${who(sql`r.updated_by`)} as by, ${iso(sql`r.updated_at`)} as at,
            r.version, r.sync_state as sync, ${iso(sql`r.synced_at`)} as "syncedAt",
            case when r.sync_state = 'failed' then coalesce(r.synced_values ->> '_reason', r.last_error) end as problem
          from rate_day r where r.rate_plan_id = ${ratePlanId} and r.date = ${night}`,
    );
    return row ?? null;
  }
}

/** Changes older than anybody asks about (spec 13 §13.4). */
export async function erasePriceHistory(tx: Tx, beforeIso: string): Promise<number> {
  const gone = await rawRows<{ id: string }>(
    tx,
    sql`delete from rate_change where changed_at < ${beforeIso} returning id`,
  );
  return gone.length;
}
