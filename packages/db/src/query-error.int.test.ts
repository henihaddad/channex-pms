import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { Id } from "@pms/core";
import type { DbHandle } from "./client.js";
import * as schema from "./schema/index.js";
import { rawRows, withoutTenant, withTenant } from "./tenant.js";
import { createTestDb } from "./testing/index.js";

const ORG = Id.next();
const actor = { type: "user" as const, id: Id.next() };
let handle: DbHandle;
beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "Q", slug: "q", country: "PT", defaultCurrency: "EUR" }),
  );
});
afterAll(() => handle.close());

/** Everything of an error that a log, a crash report or a page could show. */
async function told(run: () => Promise<unknown>): Promise<{ error: Error; all: string }> {
  try {
    await run();
  } catch (e) {
    const error = e as Error;
    const own = inspect(error, { depth: 10, showHidden: true, getters: true });
    return { error, all: [own, String(error), error.stack, JSON.stringify(error)].join("\n") };
  }
  throw new Error("expected the database to refuse it");
}
const codeOf = (e: unknown): unknown =>
  e instanceof Error ? ((e as Error & { code?: unknown }).code ?? codeOf(e.cause)) : undefined;

const GUEST = { mail: "ines.duarte@example.com", said: "Room 4\n    at 5pm, code 7731 $& $1" };

describe("an error of the database names nobody (PRIV-2)", () => {
  it("not the values of the statement, nor the row it was refused for", async () => {
    const user = (id: string) =>
      withoutTenant(handle.db, (tx) =>
        tx.insert(schema.user).values({ id, email: GUEST.mail, name: GUEST.said }),
      );
    await user(Id.next());
    const { error, all } = await told(() => user(Id.next()));
    for (const secret of [GUEST.mail, "Room 4", "5pm", "7731"]) expect(all).not.toContain(secret);
    // what finds the fault is still there
    expect(error.message).toMatch(/^duplicate key value violates unique constraint "\w+": insert/);
    expect(codeOf(error)).toBe("23505");
    expect(error.stack).toMatch(/^Error: duplicate key value [^\n]*\n\s+at /);
  });

  it("in a tenant's transaction and in a query of its own just the same", async () => {
    const ask = sql`select ${GUEST.mail}::text as mail, ${GUEST.said}::text as said, 1 / 0 as n`;
    for (const run of [
      () => withTenant(handle.db, { orgId: ORG, actor }, (tx) => tx.execute(ask)),
      () => withTenant(handle.db, { orgId: ORG, actor }, (tx) => rawRows(tx, ask)),
      () => rawRows(handle.db, ask),
    ]) {
      const { error, all } = await told(run);
      expect(all).not.toContain(GUEST.mail);
      expect(all).not.toContain("7731");
      expect(error.message).toMatch(/^division by zero: select \$1::text/);
      expect(codeOf(error)).toBe("22012");
    }
  });

  it("leaves every other error as it was thrown", async () => {
    const mine = Object.assign(new RangeError("too many nights"), { detail: "31 of 30" });
    await expect(
      withTenant(handle.db, { orgId: ORG, actor }, async () => {
        throw mine;
      }),
    ).rejects.toBe(mine);
    expect(mine).toMatchObject({ message: "too many nights", detail: "31 of 30" });
  });
});
