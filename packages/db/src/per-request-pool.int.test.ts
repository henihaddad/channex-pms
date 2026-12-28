import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { connectPg } from "./client.js";

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/**
 * ADR-0008/0013: on Workers a request shares one connection, its transactions queued. A holder
 * that waited in the queue must keep the connection past the idle close the holder before it
 * armed on release (2026-11-26: /book's parallel per-organization searches died with "Client was
 * closed and is not queryable" once a queued transaction ran longer than the idle window).
 */
describe.skipIf(!url)("per-request connection", () => {
  it("keeps the shared connection open for a queued transaction longer than the idle window", async () => {
    const key = {};
    const handle = connectPg(url!, { perRequest: true, scope: () => ({ key }) });
    const slow = () =>
      handle.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_sleep(0.5)`);
        const r = await tx.execute(sql`select 1 as one`);
        return (r.rows[0] as { one: number }).one;
      });
    await expect(Promise.all([slow(), slow(), slow()])).resolves.toEqual([1, 1, 1]);
    await handle.close();
  });

  it("runs a request's transactions in parallel on at most three connections", async () => {
    const key = {};
    const handle = connectPg(url!, { perRequest: true, scope: () => ({ key }) });
    const slow = () =>
      handle.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_sleep(0.4)`);
        const r = await tx.execute(sql`select pg_backend_pid() as pid`);
        return (r.rows[0] as { pid: number }).pid;
      });
    const started = Date.now();
    const pids = await Promise.all([slow(), slow(), slow(), slow(), slow()]);
    const took = Date.now() - started;
    // five 0.4 s transactions on three connections: two rounds, not five
    expect(took).toBeLessThan(1500);
    expect(new Set(pids).size).toBeLessThanOrEqual(3);
    expect(new Set(pids).size).toBeGreaterThan(1);
    await handle.close();
  });
});

describe.skipIf(!url)("the pool of a process that stays up", () => {
  it("goes on after Postgres closed its idle connections, as a restart does", async () => {
    const handle = connectPg(url!);
    const pid = async (): Promise<number> => {
      const r = await handle.db.execute(sql`select pg_backend_pid() as pid`);
      return (r.rows[0] as { pid: number }).pid;
    };
    const first = await pid();
    const other = connectPg(url!);
    await other.db.execute(sql`select pg_terminate_backend(${first})`);
    await other.close();
    await new Promise((r) => setTimeout(r, 100));
    // without a listener the event of the closed connection ends the process, and this test with it
    expect(await pid()).not.toBe(first);
    await handle.close();
  });
});
