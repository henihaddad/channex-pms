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

/** Whether a place has such nights. A plan the channel manager does not know yet has to wait for it. */
const hasLeftBehind = (property: SQL): SQL => sql`(
  exists (select 1 from availability_day a where a.property_id = ${property} and ${leftBehind(sql`a`)})
  or exists (select 1 from rate_day r join rate_plan rp on rp.id = r.rate_plan_id
    where r.property_id = ${property} and rp.channex_rate_plan_id is not null and rp.archived_at is null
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

/**
 * CH-6 / provisioning / force resync: every cell back to pending so the next push covers the
 * whole horizon. Cells that failed validation are included: the person asking for a resync
 * has fixed or accepted them, and a cell kept out of the pipeline forever helps nobody.
 */
export async function markAllPending(tx: Tx, propertyId: string): Promise<number> {
  const a = await tx.execute(
    sql`update rate_day set sync_state = 'pending', last_error = null, attempts = 0, version = version + 1, updated_at = now() where property_id = ${propertyId} and (sync_state <> 'pending' or last_error is not null)`,
  );
  const b = await tx.execute(
    sql`update availability_day set sync_state = 'pending', last_error = null, attempts = 0, version = version + 1, updated_at = now() where property_id = ${propertyId} and (sync_state <> 'pending' or last_error is not null)`,
  );
  return (
    Number((a as { rowCount?: number }).rowCount ?? 0) +
    Number((b as { rowCount?: number }).rowCount ?? 0)
  );
}

/**
 * "Send again" for the nights a channel refused or shows differently, and only those. A refused
 * night otherwise waits until somebody edits it; the person asking has seen the reason.
 */
export async function markBrokenPending(tx: Tx, propertyId: string): Promise<number> {
  const again = (table: "rate_day" | "availability_day") =>
    tx.execute(
      sql`update ${sql.identifier(table)} set sync_state = 'pending', last_error = null, attempts = 0, version = version + 1, updated_at = now() where property_id = ${propertyId} and sync_state in ('failed', 'conflicted')`,
    );
  const done = [await again("rate_day"), await again("availability_day")];
  return done.reduce((n, r) => n + Number((r as { rowCount?: number }).rowCount ?? 0), 0);
}

export async function pendingCellCount(tx: Tx, propertyId: string): Promise<number> {
  const [r] = await rawRows<{ n: number }>(
    tx,
    sql`select ((select count(*) from rate_day where property_id = ${propertyId} and sync_state in ('pending','in_flight','failed','conflicted'))
      + (select count(*) from availability_day where property_id = ${propertyId} and sync_state in ('pending','in_flight','failed','conflicted')))::int as n`,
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
