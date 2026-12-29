import type { Clock, Id } from "@pms/core";
import {
  asSystem,
  enqueueCoalesced,
  rawRows,
  sql,
  withoutTenant,
  type Db,
  type SQL,
  type Tx,
} from "@pms/db";

/** Ask for a push of what waits at a place. Changes made before it leaves share it (spec 05 §5.4.1). */
export async function queueAriPush(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  source: string,
): Promise<void> {
  await enqueueCoalesced(tx, {
    type: "ari.changed",
    orgId: orgId as Id,
    aggregate: { kind: "property", id: propertyId as Id },
    payload: { propertyId, source },
    occurredAt: new Date(nowMs).toISOString(),
  });
}

/**
 * Nights that wait although nobody asks for their push any more: changed more than five minutes
 * ago and still here (a queue that lost its jobs, a worker that died), or taken by the channel and
 * shown differently since. One that keeps coming back different is sent again after ten minutes,
 * then twenty, forty, and in the end once a day: a value the channel never takes must not use up
 * the requests of all the others.
 */
const leftBehind = (
  cell: SQL,
): SQL => sql`${cell}.sync_state in ('pending', 'in_flight', 'conflicted')
  and case when ${cell}.sync_state = 'conflicted'
    then ${cell}.synced_at is null
      or ${cell}.synced_at < now() - interval '10 minutes' * power(2, least(greatest(${cell}.attempts, 1), 8) - 1)
    else ${cell}.updated_at < now() - interval '5 minutes' end`;

/**
 * Whether a place has such nights. A plan the channel manager does not know yet has to wait for it,
 * and prices wait while the account is closing (`processAriPush`).
 */
const hasLeftBehind = (property: SQL): SQL => sql`(
  exists (select 1 from availability_day a where a.property_id = ${property} and ${leftBehind(sql`a`)})
  or exists (select 1 from rate_day r join rate_plan rp on rp.id = r.rate_plan_id
    where r.property_id = ${property} and rp.channex_rate_plan_id is not null and rp.archived_at is null
      and not exists (select 1 from organization o where o.id = r.org_id and o.state = 'offboarding')
      and ${leftBehind(sql`r`)}))`;

/** Ask for a push of the nights left behind at one place, if there are any. */
export async function queueLeftBehind(
  tx: Tx,
  orgId: string,
  propertyId: string,
  nowMs: number,
  source: string,
): Promise<boolean> {
  const [r] = await rawRows<{ some: boolean }>(
    tx,
    sql`select ${hasLeftBehind(sql`${propertyId}::uuid`)} as some`,
  );
  if (r?.some) await queueAriPush(tx, orgId, propertyId, nowMs, source);
  return r?.some === true;
}

/** How long a push that cannot get through keeps trying. After that the sweep asks for it again. */
export const PUSH_TRIED_MS = 15 * 60_000;

/**
 * Every few minutes, over all places on air: what was left behind is asked for again, unless
 * somebody asked a moment ago and that push may still be trying.
 */
export async function sweepAri(deps: { db: Db; clock: Clock }): Promise<number> {
  const places = await withoutTenant(deps.db, (tx) =>
    rawRows<{ orgId: string; id: string }>(
      tx,
      sql`with asked as materialized (
            select aggregate ->> 'id' as place from outbox_event
            where type = 'ari.changed' and (published_at is null
              or published_at > now() - ${PUSH_TRIED_MS / 1000} * interval '1 second'))
          select p.org_id as "orgId", p.id from property p
          where p.state in ('syncing', 'live') and p.archived_at is null
            and not exists (select 1 from asked where asked.place = p.id::text)
            and ${hasLeftBehind(sql`p.id`)}`,
    ),
  );
  const nowMs = deps.clock.now().epochMilliseconds;
  for (const p of places)
    await asSystem(deps.db, p.orgId, (tx) => queueAriPush(tx, p.orgId, p.id, nowMs, "sweep"));
  return places.length;
}

/** Nights from the property's today on wait for a push again. No channel takes one that is over (docs: ari). */
async function backToPending(
  tx: Tx,
  propertyId: string,
  nowMs: number,
  which: SQL,
): Promise<number> {
  const now = new Date(nowMs).toISOString();
  let marked = 0;
  for (const table of [sql`rate_day`, sql`availability_day`]) {
    const [row] = await rawRows<{ n: number }>(
      tx,
      sql`with marked as (
            update ${table} d
            set sync_state = 'pending', last_error = null, attempts = 0, version = d.version + 1, updated_at = now()
            from property p
            where d.property_id = ${propertyId} and p.id = d.property_id
              and d.date >= (${now}::timestamptz at time zone p.timezone)::date and ${which}
            returning 1)
          select count(*)::int as n from marked`,
    );
    marked += row?.n ?? 0;
  }
  return marked;
}

/**
 * CH-6 / provisioning / force resync: the whole horizon goes out with the next push. Cells that
 * failed validation are included: the person asking for a resync has fixed or accepted them, and a
 * cell kept out of the pipeline forever helps nobody.
 */
export const markAllPending = (tx: Tx, propertyId: string, nowMs: number): Promise<number> =>
  backToPending(
    tx,
    propertyId,
    nowMs,
    sql`(d.sync_state <> 'pending' or d.last_error is not null)`,
  );

/**
 * "Send again" for the nights a channel refused or shows differently, and only those. A refused
 * night otherwise waits until somebody edits it; the person asking has seen the reason.
 */
export const markBrokenPending = (tx: Tx, propertyId: string, nowMs: number): Promise<number> =>
  backToPending(tx, propertyId, nowMs, sql`d.sync_state in ('failed', 'conflicted')`);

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
