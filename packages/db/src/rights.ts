import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { migrationsFolder, type Db } from "./client.js";

/**
 * A database that came out of a backup has the tables and none of the rights: every request would
 * end at `role "pms_app" does not exist`. On a managed server the owner is often a role like any
 * other, which may make `pms_app` and not take it on, and which the policies hold as well. This puts
 * both right (`packages/db/rights.sql`) and says whether it had to. An empty database is left alone,
 * because its migrations come first.
 */
export async function giveRights(db: Pick<Db, "execute">): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select to_regclass('public.organization') is not null and (
      not exists (select from pg_roles r where r.rolname = 'pms_app'
        and has_table_privilege(r.oid, to_regclass('public.organization'), 'select')
        and pg_has_role(current_user, r.oid, 'set'))
      or exists (select from pg_class c join pg_roles me on me.rolname = current_user
        where c.relnamespace = 'public'::regnamespace and c.relforcerowsecurity
          and c.relowner = me.oid and not me.rolsuper and not me.rolbypassrls)) as missing`);
  if (!(rows[0] as { missing: boolean }).missing) return false;
  const text = await readFile(join(await migrationsFolder(), "../rights.sql"), "utf8");
  for (const statement of text.split("--> statement-breakpoint"))
    await db.execute(sql.raw(statement));
  return true;
}
