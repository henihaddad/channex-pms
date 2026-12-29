import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { DbHandle } from "./client.js";
import { rawRows, withoutTenant } from "./tenant.js";
import { createTestDb } from "./testing/index.js";

/**
 * The tests run on a real server in CI and in the process elsewhere, and both have to hand figures
 * over the same way: what adds up in one must not be glued together in the other.
 */
let handle: DbHandle;
beforeAll(async () => {
  handle = await createTestDb();
});
afterAll(() => handle.close());

describe("figures read from the database", () => {
  it("are numbers, and a BigInt once a number could not be exact", async () => {
    const [row] = await withoutTenant(handle.db, (tx) =>
      rawRows(
        tx,
        sql`select 8500::bigint as amount, count(*) as n, 9007199254740993::bigint as large, null::bigint as none
            from (values (1), (2)) as v`,
      ),
    );
    expect(row).toEqual({ amount: 8500, n: 2, large: 9_007_199_254_740_993n, none: null });
  });
});
