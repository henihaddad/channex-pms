import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema/index.js";

/**
 * A bigint is a number here, exactly as the in-process database gives it. The driver hands it over as
 * text: "8500" where the types say 8500, so an amount in minor units is refused by `Money`, or glued
 * to the next one instead of added, and only on a real server. A figure too large to be exact stays a
 * BigInt, which no sum takes by mistake.
 */
pg.types.setTypeParser(pg.types.builtins.INT8, (text) => {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : BigInt(text);
});

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema> | PgliteDatabase<Schema>;

/** Resolved lazily: Workers bundles have no filesystem and never migrate. */
export async function migrationsFolder(): Promise<string> {
  const path = await import("node:path");
  const url = await import("node:url");
  return path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../migrations");
}

async function migrateWith(
  db: Db,
  migrate: (config: { migrationsFolder: string }) => Promise<void>,
): Promise<boolean> {
  const { giveRights } = await import("./rights.js");
  // a database out of a backup has lost them, and a new migration may have some of its own to give
  const before = await giveRights(db);
  await migrate({ migrationsFolder: await migrationsFolder() });
  // a managed server gives its owner fewer than a superuser has, also to a table that is new
  return (await giveRights(db)) || before;
}

export interface DbHandle {
  db: Db;
  driver: "pg" | "pglite";
  /**
   * Run pending migrations. Only ever called by the explicit migrate job or the test harness.
   * True when it had to give the app rights that the server or a backup had left out.
   */
  migrate(): Promise<boolean>;
  close(): Promise<void>;
}

/** A request (or job) that may share one connection across its transactions and queries. */
export interface RequestScope {
  /** Identity of the request; connections are cached per key and dropped when it is collected. */
  key: object;
  /** Keeps the runtime alive until the idle connection has been closed (Workers `ctx.waitUntil`). */
  waitUntil?: (p: Promise<unknown>) => void;
}

export interface ConnectPgOptions {
  /**
   * Short-lived connections instead of a shared pool. Cloudflare Workers forbid
   * sharing a socket across requests; behind Hyperdrive the origin pool lives on
   * Cloudflare's side, so opening one is cheap.
   */
  perRequest?: boolean;
  max?: number;
  /**
   * With `perRequest`, the current scope: every transaction and query of the same
   * scope reuses one connection, serialised like the single-connection
   * development database (ADR-0007), and it closes shortly after the last use.
   * Without a scope each transaction opens its own connection.
   */
  scope?: () => RequestScope | undefined;
}

type ConnectCallback = (
  err: Error | undefined,
  client: pg.PoolClient | undefined,
  done: (release?: Error | boolean) => void,
) => void;

/**
 * A `pg.Pool` whose every checkout is a fresh `pg.Client` closed on release.
 * Subclassing keeps drizzle's `instanceof Pool` transaction path (connect →
 * begin … commit → release) working unchanged.
 */
const SCOPE_IDLE_MS = 300;
const SCOPE_WAIT_MS = 10_000;
/**
 * Connections one request may hold at once. A console page runs its layout's and its own reads
 * in parallel (about ten transactions); on one connection they queued, about 67 round trips one
 * after another (2026-12-18). Workers allow six simultaneous outbound connections per request, so
 * three leaves room for provider calls.
 */
const SCOPE_MAX_CONNECTIONS = 3;

/** One connection of a request, with its FIFO of holders. */
interface Slot {
  conn: Promise<pg.Client>;
  /** The tail of the chain of holders. */
  tail: Promise<void>;
  /** Holders queued or running on this connection. */
  holders: number;
  idle: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
  finish: () => void;
}

class PerRequestPool extends pg.Pool {
  private readonly scoped = new WeakMap<object, Slot[]>();

  constructor(
    private readonly connectionString: string,
    private readonly scope: (() => RequestScope | undefined) | undefined,
  ) {
    super({ connectionString, max: 1 });
  }

  private async fresh(): Promise<pg.PoolClient> {
    const client = new pg.Client({ connectionString: this.connectionString });
    await client.connect();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      void client.end().catch(() => undefined);
    };
    return Object.assign(client, { release });
  }

  private close(scope: RequestScope, slots: Slot[], slot: Slot): void {
    if (slot.closed) return;
    slot.closed = true;
    if (slot.idle) clearTimeout(slot.idle);
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    if (slots.length === 0 && this.scoped.get(scope.key) === slots) this.scoped.delete(scope.key);
    void slot.conn
      .then((c) => c.end())
      .catch(() => undefined)
      .finally(() => slot.finish());
  }

  private open(scope: RequestScope, slots: Slot[]): Slot {
    let finish = () => undefined as void;
    const done = new Promise<void>((r) => {
      finish = r;
    });
    scope.waitUntil?.(done);
    const slot: Slot = {
      conn: Promise.resolve(null as unknown as pg.Client),
      tail: Promise.resolve(),
      holders: 0,
      idle: undefined,
      closed: false,
      finish,
    };
    slot.conn = (async () => {
      const client = new pg.Client({ connectionString: this.connectionString });
      await client.connect();
      client.on("error", () => this.close(scope, slots, slot));
      return client;
    })();
    slots.push(slot);
    return slot;
  }

  /**
   * Up to SCOPE_MAX_CONNECTIONS connections per scope: an idle one first, then a new one, then the
   * queue of the least busy. A holder that never comes back falls through to a fresh connection.
   */
  private async checkout(): Promise<pg.PoolClient> {
    const scope = this.scope?.();
    if (!scope) return this.fresh();
    let slots = this.scoped.get(scope.key);
    if (!slots) {
      slots = [];
      this.scoped.set(scope.key, slots);
    }
    const live = slots.filter((x) => !x.closed);
    const slot =
      live.find((x) => x.holders === 0) ??
      (live.length < SCOPE_MAX_CONNECTIONS
        ? this.open(scope, slots)
        : live.reduce((a, b) => (b.holders < a.holders ? b : a)));
    slot.holders += 1;
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = undefined;
    const previous = slot.tail;
    let unlock!: () => void;
    slot.tail = new Promise<void>((r) => {
      unlock = r;
    });
    const set = slots;
    let client: pg.Client;
    try {
      client = await slot.conn;
    } catch {
      slot.holders -= 1;
      unlock();
      this.close(scope, set, slot);
      return this.fresh();
    }
    const timedOut = await Promise.race([
      previous.then(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(true), SCOPE_WAIT_MS)),
    ]);
    if (timedOut || slot.closed) {
      slot.holders -= 1;
      unlock();
      if (timedOut) console.warn("db: request connection held too long; opening a separate one");
      return this.fresh();
    }
    // the holder before us may have armed the idle close when it released; this holder keeps it
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = undefined;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      slot.holders -= 1;
      unlock();
      if (slot.holders > 0 || slot.closed) return;
      if (slot.idle) clearTimeout(slot.idle);
      slot.idle = setTimeout(() => this.close(scope, set, slot), SCOPE_IDLE_MS);
    };
    return Object.assign(client, { release });
  }

  // pg's overloads are callback-or-promise. `Pool.query` funnels through `connect`, so overriding it is enough.
  override connect(): Promise<pg.PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(cb?: ConnectCallback): Promise<pg.PoolClient> | void {
    const p = this.checkout();
    if (!cb) return p;
    p.then(
      (c) => cb(undefined, c, () => c.release()),
      (e: unknown) => cb(e as Error, undefined, () => undefined),
    );
  }

  override end(): Promise<void> {
    return Promise.resolve();
  }
}

/** node-postgres pool. The connecting role should be `pms_app` in production. */
export function connectPg(connectionString: string, opts: ConnectPgOptions = {}): DbHandle {
  const pool = opts.perRequest
    ? new PerRequestPool(connectionString, opts.scope)
    : new pg.Pool({ connectionString, max: opts.max ?? 10 });
  // Postgres closed an idle connection: a restart, a failover, an administrator. The pool has
  // dropped it by now and opens another when one is needed; without a listener Node would take
  // the event for a crash and stop the process.
  pool.on("error", () => undefined);
  const db = drizzlePg(pool, { schema, casing: "snake_case" });
  return {
    db,
    driver: "pg",
    migrate: () => migrateWith(db, (config) => migratePg(db, config)),
    close: () => pool.end(),
  };
}

/** In-process Postgres (WASM) for tests and local development without Docker. Loaded on demand so Workers bundles never carry it. */
export async function connectPglite(dataDir?: string): Promise<DbHandle> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { btree_gist } = await import("@electric-sql/pglite/contrib/btree_gist");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = dataDir
    ? new PGlite(dataDir, { extensions: { btree_gist } })
    : new PGlite({ extensions: { btree_gist } });
  await client.waitReady;
  const db = drizzle(client, { schema, casing: "snake_case" });
  return {
    db,
    driver: "pglite",
    migrate: () => migrateWith(db, (config) => migrate(db, config)),
    close: () => client.close(),
  };
}

/** DATABASE_URL when set (per-request connections when DATABASE_PER_REQUEST=1, as on Workers), otherwise PGlite. */
export async function connect(
  env: NodeJS.ProcessEnv = process.env,
  opts: Pick<ConnectPgOptions, "scope"> = {},
): Promise<DbHandle> {
  if (env.DATABASE_URL)
    return connectPg(env.DATABASE_URL, {
      perRequest: env.DATABASE_PER_REQUEST === "1",
      ...(opts.scope ? { scope: opts.scope } : {}),
    });
  return connectPglite(env.PGLITE_DATA_DIR);
}
