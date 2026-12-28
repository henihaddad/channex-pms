import { rawRows, sql, withoutTenant, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * One after the other. What goes wrong with one is told to `trouble` and holds up nothing behind it.
 * When it went wrong with every single one the reason lies elsewhere, the database is away for
 * example: then the whole has failed, and whoever started it tries again.
 */
export async function oneByOne<I, T>(
  items: readonly I[],
  work: (item: I) => Promise<T>,
  trouble: (item: I, err: unknown) => void,
): Promise<T[]> {
  const done: T[] = [];
  const failed: unknown[] = [];
  for (const item of items)
    try {
      done.push(await work(item));
    } catch (err) {
      failed.push(err);
      trouble(item, err);
    }
  if (failed.length > 0 && done.length === 0) throw failed[0];
  return done;
}

/** A job that every organization has a part in: trouble at one of them is logged as `<job>.failed`. */
export function eachOrg<T>(
  log: Pick<Logger, "error">,
  job: string,
  orgs: readonly string[],
  work: (orgId: string) => Promise<T>,
): Promise<T[]> {
  return oneByOne(orgs, work, (orgId, err) => {
    log.error({ orgId, err }, `${job}.failed`);
  });
}

/** Every organization that has a listing. */
export async function orgsWithListings(db: Db): Promise<string[]> {
  const rows = await withoutTenant(db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from property where archived_at is null order by 1`,
    ),
  );
  return rows.map((r) => r.id);
}
