import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import { connectPglite, type Db } from "./client.js";
import { giveRights } from "./rights.js";
import * as schema from "./schema/index.js";
import { asSystem, rawRows, withoutTenant } from "./tenant.js";

/** Who may do what, table by table, function by function, and with a table that is yet to come. */
const rights = async (db: Db) =>
  (
    await db.execute(sql`
      select c.oid::regclass::text as name, c.relacl::text as acl from pg_class c
        where c.relnamespace in ('public'::regnamespace, 'reporting'::regnamespace) and c.relkind in ('r', 'v')
      union all select n.nspname, has_schema_privilege('pms_app', n.oid, 'usage')::text from pg_namespace n
        where n.nspname in ('public', 'reporting')
      union all select p.proname, p.proacl::text from pg_proc p where p.prosecdef and p.prorettype <> 'trigger'::regtype
      union all select 'new tables', d.defaclacl::text from pg_default_acl d
      order by 1`)
  ).rows;

describe("a database that came out of a backup", () => {
  it("has its rights back before anything is migrated, once, and the same ones", async () => {
    const handle = await connectPglite();
    const { db } = handle;
    // empty: the first migration gives them
    expect(await giveRights(db)).toBe(false);
    expect(await handle.migrate()).toBe(false);
    const before = await rights(db);
    expect(before.length).toBeGreaterThan(100);
    expect(before.map((r) => r["name"])).toEqual(
      expect.arrayContaining([
        "resolve_webhook_token",
        "resolve_api_key",
        "remote_property_linked",
      ]),
    );
    expect(await giveRights(db)).toBe(false);

    // a server that has never heard of the role, and functions as they are when nobody took a right away
    await db.execute(sql`drop owned by pms_app`);
    await db.execute(sql`drop role pms_app`);
    await db.execute(sql`grant execute on all functions in schema public to public`);
    expect(await giveRights(db)).toBe(true);
    expect(await rights(db)).toEqual(before);
    expect(await giveRights(db)).toBe(false);
    await handle.close();
  });
});

/** RDS, Cloud SQL: whoever owns the database is a role like any other there. */
describe("a managed server, where the owner may not look past the policies", () => {
  it("lets people sign up and the worker find them, and keeps tenants apart", async () => {
    const handle = await connectPglite();
    const { db } = handle;
    await db.execute(sql`create role landlord login createrole nobypassrls`);
    await db.execute(sql`alter database postgres owner to landlord`);
    await db.execute(sql`set session authorization landlord`);
    expect(await handle.migrate()).toBe(true);
    expect(await handle.migrate()).toBe(false);

    const [one, two] = [Id.next(), Id.next()];
    const org = (id: string) => ({
      id,
      name: "O",
      slug: id,
      country: "PT",
      defaultCurrency: "EUR",
    });
    const signUp = (id: string) =>
      withoutTenant(db, (tx) => tx.insert(schema.organization).values(org(id)));
    await signUp(one);
    await signUp(two);
    for (const id of [one, two])
      await asSystem(db, id, (tx) =>
        tx.insert(schema.property).values({
          id: Id.next(),
          orgId: id,
          kind: "multi_unit",
          title: "Flat",
          currency: "EUR",
          timezone: "Europe/Lisbon",
        }),
      );
    const seen = sql`select org_id as "orgId" from property order by org_id`;
    expect(await withoutTenant(db, (tx) => rawRows(tx, seen))).toHaveLength(2);
    expect(await asSystem(db, one, (tx) => rawRows(tx, seen))).toEqual([{ orgId: one }]);
    const foreign = asSystem(db, one, (tx) =>
      tx.insert(schema.property).values({
        id: Id.next(),
        orgId: two,
        kind: "multi_unit",
        title: "Not mine",
        currency: "EUR",
        timezone: "Europe/Lisbon",
      }),
    );
    await expect(foreign).rejects.toMatchObject({ cause: { code: "42501" } });
    await handle.close();
  });
});
