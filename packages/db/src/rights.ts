import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import type { Db } from "./client.js";

/**
 * A database that came out of a backup has the tables and none of the rights: every request would
 * end at `role "pms_app" does not exist`. This gives them back (`packages/db/rights.sql`) and says
 * whether it had to. An empty database is left alone, because its first migration does the same.
 */
export async function giveRightsBack(db: Pick<Db, "execute">): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select to_regclass('public.organization') is not null
      and not exists (select from pg_roles r where r.rolname = 'pms_app'
        and has_table_privilege(r.oid, to_regclass('public.organization'), 'select')) as missing`);
  if (!(rows[0] as { missing: boolean }).missing) return false;
  const text = await readFile(new URL("../rights.sql", import.meta.url), "utf8");
  for (const statement of text.split("--> statement-breakpoint"))
    await db.execute(sql.raw(statement));
  return true;
}
