import type { Id } from "@pms/core";
import { enqueueOutbox, rawRows, sql, withoutTenant, type Db, type Tx } from "@pms/db";

/**
 * Tells the worker that prices or free nights of a property wait to be sent (spec 05 §5.4.1): once
 * per transaction, however many cells it wrote. The push takes along whatever waits when it runs.
 */
export async function queueAriPush(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  source: string,
): Promise<void> {
  await enqueueOutbox(
    tx,
    {
      type: "ari.changed",
      orgId: orgId as Id,
      aggregate: { kind: "property", id: propertyId as Id },
      payload: { propertyId, source },
      occurredAt: new Date(nowMs).toISOString(),
      dedupeKey: `ari.changed:${propertyId}:${String(nowMs)}`,
    },
    { perTransaction: true },
  );
}

/** How long a change may wait before somebody asks where it is. */
const OVERDUE_MINUTES = 5;

/**
 * Properties whose prices or free nights changed a while ago and still wait: the push that was to
 * take them died, or never came. A night that stays open on a channel is a night sold twice, so
 * the sweep sends them again without waiting for the next change or the nightly check.
 */
export async function overduePushes(db: Db): Promise<Array<{ orgId: string; propertyId: string }>> {
  return withoutTenant(db, (tx) =>
    rawRows<{ orgId: string; propertyId: string }>(
      tx,
      sql`select p.org_id as "orgId", p.id as "propertyId" from property p
          where p.archived_at is null and p.state in ('syncing', 'live') and p.channex_property_id is not null
            and (exists (select 1 from availability_day a where a.property_id = p.id and a.sync_state in ('pending', 'in_flight')
                  and a.date >= (now() at time zone p.timezone)::date and a.updated_at < now() - make_interval(mins => ${OVERDUE_MINUTES}))
              or exists (select 1 from rate_day r where r.property_id = p.id and r.sync_state in ('pending', 'in_flight')
                  and r.date >= (now() at time zone p.timezone)::date and r.updated_at < now() - make_interval(mins => ${OVERDUE_MINUTES})))
          order by p.org_id, p.id`,
    ),
  );
}

/**
 * CH-6 / provisioning / force resync: every cell from the property's today on goes back to pending,
 * so the next push covers the whole horizon. Cells that failed validation are included: the person
 * asking for a resync has fixed or accepted them, and a cell kept out of the pipeline forever helps
 * nobody. Nights that are over stay as they are: no channel takes them (docs: ari).
 */
export async function markAllPending(tx: Tx, propertyId: string, nowMs: number): Promise<number> {
  const now = new Date(nowMs).toISOString();
  let marked = 0;
  for (const table of [sql`rate_day`, sql`availability_day`]) {
    const [row] = await rawRows<{ n: number }>(
      tx,
      sql`with marked as (
            update ${table} d
            set sync_state = 'pending', last_error = null, version = d.version + 1, updated_at = now()
            from property p
            where d.property_id = ${propertyId} and p.id = d.property_id
              and d.date >= (${now}::timestamptz at time zone p.timezone)::date
              and (d.sync_state <> 'pending' or d.last_error is not null)
            returning 1)
          select count(*)::int as n from marked`,
    );
    marked += row?.n ?? 0;
  }
  return marked;
}

/** Cells that still have to reach the channels. Nights that are over do not (`past`). */
export async function pendingCellCount(tx: Tx, propertyId: string): Promise<number> {
  const [r] = await rawRows<{ n: number }>(
    tx,
    sql`select ((select count(*) from rate_day where property_id = ${propertyId} and sync_state in ('pending','in_flight','failed','conflicted'))
      + (select count(*) from availability_day where property_id = ${propertyId} and sync_state in ('pending','in_flight','failed','conflicted')))::int as n`,
  );
  return r?.n ?? 0;
}

/** Every night of a property's calendar, sent or not. */
export async function cellCount(tx: Tx, propertyId: string): Promise<number> {
  const [r] = await rawRows<{ n: number }>(
    tx,
    sql`select ((select count(*) from rate_day where property_id = ${propertyId})
      + (select count(*) from availability_day where property_id = ${propertyId}))::int as n`,
  );
  return r?.n ?? 0;
}

/** Organizations that have properties in the given states; the worker iterates tenants this way. */
export async function orgsWithProperties(db: Tx, states: readonly string[]): Promise<string[]> {
  const rows = await rawRows<{ org_id: string }>(
    db,
    sql`select distinct org_id from property where archived_at is null and state in (${sql.join(
      states.map((s) => sql`${s}`),
      sql`, `,
    )})`,
  );
  return rows.map((r) => r.org_id);
}
