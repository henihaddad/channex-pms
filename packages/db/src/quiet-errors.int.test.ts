import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import { createTestDb } from "./testing/index.js";
import { asSystem, rawRows, schema, sql, withoutTenant, type DbHandle } from "./index.js";

/** PRIV-2: a query that fails ends up in a log, and what it was given does not. */
describe("a failed query", () => {
  let handle: DbHandle;
  const ORG = Id.next();
  const EMAIL = `ana.${Id.next()}@example.org`;
  beforeAll(async () => {
    handle = await createTestDb();
    await withoutTenant(handle.db, async (tx) => {
      await tx.insert(schema.organization).values({
        id: ORG,
        name: "O",
        slug: `quiet-${ORG}`,
        country: "PT",
        defaultCurrency: "EUR",
      });
      await tx.insert(schema.user).values({ id: Id.next(), email: EMAIL, name: "Ana Reis" });
    });
  });
  afterAll(() => handle.close());

  const failure = async (p: Promise<unknown>): Promise<Error & { cause: Error }> => {
    try {
      await p;
    } catch (e) {
      return e as Error & { cause: Error };
    }
    throw new Error("nothing went wrong");
  };
  /** Everything a logger or the console would write down. */
  const written = (e: Error): string =>
    [e.message, e.stack, JSON.stringify(e), inspect(e, { depth: 9, showHidden: true })].join("\n");

  it("names the statement and the constraint, not the row that was in the way", async () => {
    const e = await failure(
      withoutTenant(handle.db, (tx) =>
        tx.insert(schema.user).values({ id: Id.next(), email: EMAIL, name: "Ana Reis" }),
      ),
    );
    expect(written(e)).not.toContain(EMAIL);
    expect(e.message).toMatch(/^Failed query: insert into "user"/);
    expect(e.stack).toContain("\n    at ");
    expect(e.cause).toMatchObject({ code: "23505", constraint: expect.stringContaining("email") });
  });

  it("does not repeat a value that does not fit", async () => {
    const e = await failure(
      asSystem(handle.db, ORG, (tx) => rawRows(tx, sql`select ${"Ana Reis"}::date as day`)),
    );
    expect(written(e)).not.toContain("Ana Reis");
    expect(e.cause.message).toBe("invalid input syntax for type date");
  });

  it("is as quiet outside a transaction", async () => {
    const e = await failure(rawRows(handle.db, sql`select ${EMAIL}::uuid`));
    expect(written(e)).not.toContain(EMAIL);
    expect(e.cause).toMatchObject({ code: "22P02" });
  });

  it("leaves other errors as they are", async () => {
    const mine = new Error('No room for: "Ana"', { cause: "params: 7" });
    const e = await failure(asSystem(handle.db, ORG, () => Promise.reject(mine)));
    expect(e).toBe(mine);
    expect(e.message).toBe('No room for: "Ana"');
  });

  it("leaves what one of our own answers says to whoever asked", async () => {
    const said = { code: "22 taken", detail: "Free on these dates: River Flat", where: "Porto" };
    const mine = Object.assign(new Error('Taken: "Harbour Flat"'), said);
    const e = await failure(asSystem(handle.db, ORG, () => Promise.reject(mine)));
    expect(e).toMatchObject({ ...said, message: 'Taken: "Harbour Flat"' });
  });
});
