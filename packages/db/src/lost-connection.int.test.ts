import { setTimeout as pause } from "node:timers/promises";
import { sql } from "drizzle-orm";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { connectPg, type Db } from "./client.js";

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

type Executor = Pick<Db, "execute">;
const pidOf = async (db: Executor) =>
  ((await db.execute(sql`select pg_backend_pid() as pid`)).rows[0] as { pid: number }).pid;

/** What a restart of Postgres, a failover or a proxy with an idle limit does to a connection. */
async function cut(pid: number): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query("select pg_terminate_backend($1)", [pid]);
  await admin.end();
  await pause(100);
}

/**
 * node-postgres announces a lost connection as an `error` event, and an event of that name that
 * nobody listens to ends a Node process: a restart of the database took the worker down with it.
 */
describe.skipIf(!url)("a connection that the database closes", () => {
  it("is replaced at the next query when nobody was using it", async () => {
    const handle = connectPg(url!, { max: 1 });
    const before = await pidOf(handle.db);
    await cut(before);
    expect(await pidOf(handle.db)).not.toBe(before);
    await handle.close();
  });

  it.each([{}, { perRequest: true }])(
    "fails the transaction it was in, and only that",
    async (o) => {
      const handle = connectPg(url!, { max: 1, ...o });
      await expect(
        handle.db.transaction(async (tx) => {
          await cut(await pidOf(tx));
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toThrow();
      expect(await pidOf(handle.db)).toBeGreaterThan(0);
      await handle.close();
    },
  );
});
