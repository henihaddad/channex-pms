import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { connectPglite, type Db } from "./client.js";
import { giveRightsBack } from "./rights.js";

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
    expect(await giveRightsBack(db)).toBe(false);
    await handle.migrate();
    const before = await rights(db);
    expect(before.length).toBeGreaterThan(100);
    expect(before.map((r) => r["name"])).toEqual(
      expect.arrayContaining([
        "resolve_webhook_token",
        "resolve_api_key",
        "remote_property_linked",
      ]),
    );
    expect(await giveRightsBack(db)).toBe(false);

    // a server that has never heard of the role, and functions as they are when nobody took a right away
    await db.execute(sql`drop owned by pms_app`);
    await db.execute(sql`drop role pms_app`);
    await db.execute(sql`grant execute on all functions in schema public to public`);
    expect(await giveRightsBack(db)).toBe(true);
    expect(await rights(db)).toEqual(before);
    expect(await giveRightsBack(db)).toBe(false);
    await handle.close();
  });
});
