import { sql, type SQL } from "drizzle-orm";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { Db, Schema } from "./client.js";
import { withoutValues } from "./query-error.js";

export interface Actor {
  type: "user" | "service_account" | "system" | "guest" | "owner" | "automation";
  id: string;
  impersonatedBy?: string;
  /** A service account's API key name, for the activity log. */
  label?: string;
  /** Who created that key. */
  createdBy?: string;
  /** An API key, or an app connected by sign-in (spec 04 §4.7b): the activity log says which. */
  via?: "api_key" | "app";
}

export interface TenantContext {
  orgId: string;
  actor: Actor;
  requestId?: string;
}

// The transaction type is the same for both drivers at the query-builder level.
export type Tx = PgTransaction<never, Schema, ExtractTablesWithRelations<Schema>>;

/**
 * Open a tenant-scoped transaction (spec 04 §4.6 layer 1 and 2). The RLS policies
 * read `app.org_id`; nothing outside this function may touch a tenant table.
 * The role switch makes RLS bite even when connected as the migration owner.
 */
export async function withTenant<T>(
  db: Db,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withoutValues(() =>
    db.transaction(async (tx) => {
      // one round trip for the role switch and every setting: on a remote database each statement costs a hop.
      // No JIT: it takes most of a second to compile a report that then runs in fifty milliseconds.
      await tx.execute(
        sql`select set_config('role', 'pms_app', true), set_config('jit', 'off', true), set_config('app.org_id', ${ctx.orgId}, true), set_config('app.actor_id', ${ctx.actor.id}, true), set_config('app.actor_type', ${ctx.actor.type}, true), set_config('app.request_id', ${ctx.requestId ?? ""}, true)`,
      );
      return fn(tx as unknown as Tx);
    }),
  );
}

/**
 * The person at work in this transaction, or null when it is the worker, a guest, an owner or an
 * API key. For columns that say who did something, so that nobody is told of what they did.
 */
export const ACTING_USER: SQL = sql`(case when current_setting('app.actor_type', true) = 'user' then current_setting('app.actor_id', true)::uuid end)`;

/** Whoever asked for something, a person or an API key; null when it is the worker or a guest. */
export const ASKED_BY: SQL = sql`(case when current_setting('app.actor_type', true) in ('user', 'service_account') then current_setting('app.actor_id', true)::uuid end)`;

/** Worker-side variant: same isolation, system actor. */
export function asSystem<T>(
  db: Db,
  orgId: string,
  fn: (tx: Tx) => Promise<T>,
  requestId?: string,
): Promise<T> {
  return withTenant(
    db,
    { orgId, actor: { type: "system", id: "worker" }, ...(requestId ? { requestId } : {}) },
    fn,
  );
}

/**
 * Cross-tenant work (identity lookups on global tables, the outbox publisher,
 * migrations). Runs as the connecting role without a tenant setting, so RLS on
 * org tables returns nothing: global tables only.
 */
export function withoutTenant<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withoutValues(() => db.transaction(async (tx) => fn(tx as unknown as Tx)));
}

/** Rows of a raw `execute` result, whichever driver produced it. */
export function rowsOf<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const r = result as { rows?: T[] };
  return r.rows ?? [];
}

/** Raw query returning typed rows. Use inside withTenant/asSystem for tenant tables. */
export async function rawRows<T = Record<string, unknown>>(
  executor: { execute(q: SQL): Promise<unknown> },
  query: SQL,
): Promise<T[]> {
  return rowsOf<T>(await withoutValues(() => executor.execute(query)));
}

/** An instant as JSON writes it: every browser reads it the same. */
export const isoAt = (at: SQL): SQL =>
  sql`to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Several questions of one transaction, one after the other. A transaction has one connection:
 * asked together, the driver only queues them today, and refuses them in its next version.
 */
export async function inTurn<T extends readonly (() => Promise<unknown>)[]>(
  asks: readonly [...T],
): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = [];
  for (const ask of asks) out.push(await ask());
  return out as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

/** Many rows a thousand at a time: one statement takes 65,535 values at most. */
export function chunks<T>(rows: readonly T[], size = 1_000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/** Ids as one array for `= any(...)`; none at all is an empty array, not a broken statement. */
export const uuids = (ids: readonly string[]): SQL =>
  ids.length === 0
    ? sql`array[]::uuid[]`
    : sql`array[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`;
