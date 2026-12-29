import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { connectPg, connectPglite, type Db, type DbHandle } from "../client.js";
import { rawRows, withoutTenant } from "../tenant.js";

/**
 * Test database: DATABASE_URL (CI service container) or in-process PGlite.
 * On a real server every suite gets its own database (created here, dropped on
 * close) so packages running in parallel under turbo never share tables or the
 * drizzle migration schema. Every handle migrates from scratch.
 */
export async function createTestDb(): Promise<DbHandle> {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    const handle = await connectPglite();
    await handle.migrate();
    return handle;
  }
  const name = `pms_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`create database "${name}"`);
  await admin.end();
  const target = new URL(url);
  target.pathname = `/${name}`;
  const inner = connectPg(target.toString());
  await inner.migrate();
  return {
    ...inner,
    close: async () => {
      await inner.close();
      const cleanup = new pg.Client({ connectionString: url });
      await cleanup.connect();
      await cleanup.query(`drop database if exists "${name}" with (force)`).catch(() => undefined);
      await cleanup.end();
    },
  };
}

/** Every column of any table, as `table.column`, that holds one of these words in the open. */
export function columnsWith(db: Db, words: readonly string[]): Promise<string[]> {
  const like = sql.join(
    words.map((w) => sql`${`%${w}%`}`),
    sql`, `,
  );
  return withoutTenant(db, async (tx) => {
    const columns = await rawRows<{ t: string; c: string }>(
      tx,
      sql`select c.table_name as t, c.column_name as c
          from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
          where table_schema = 'public' and t.table_type = 'BASE TABLE'
            and c.data_type in ('text', 'character varying', 'json', 'jsonb', 'ARRAY')
          order by 1, 2`,
    );
    const found: string[] = [];
    for (const { t, c } of columns) {
      const hit = await rawRows(
        tx,
        sql`select 1 from ${sql.identifier(t)} where ${sql.identifier(c)}::text ilike any(array[${like}]) limit 1`,
      );
      if (hit.length > 0) found.push(`${t}.${c}`);
    }
    return found;
  });
}
