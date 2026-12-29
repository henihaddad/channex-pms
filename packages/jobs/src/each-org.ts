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

/**
 * A job that every organization has a part in. Where it went wrong it is tried once more when the
 * others are through, because a deadlock or a lost connection is over by then: many of these jobs
 * would not come round again before the next night. What goes wrong twice is logged as
 * `<job>.failed` with the organization.
 */
export async function eachOrg<T>(
  log: Pick<Logger, "error" | "warn">,
  job: string,
  orgs: readonly string[],
  work: (orgId: string) => Promise<T>,
): Promise<T[]> {
  const done: T[] = [];
  const again: string[] = [];
  for (const orgId of orgs)
    try {
      done.push(await work(orgId));
    } catch (err) {
      again.push(orgId);
      log.warn({ orgId, err }, `${job}.once_more`);
    }
  if (again.length === 0) return done;
  try {
    done.push(
      ...(await oneByOne(again, work, (orgId, err) => {
        log.error({ orgId, err }, `${job}.failed`);
      })),
    );
  } catch (err) {
    if (done.length === 0) throw err;
  }
  return done;
}

/** The same for work that was read across all of them: each organization's own, one by one. */
export async function eachOfOrgs<I extends { id: string; orgId: string }, T>(
  log: Pick<Logger, "error" | "warn">,
  job: string,
  items: readonly I[],
  work: (item: I) => Promise<T>,
): Promise<T[]> {
  const orgs = [...new Set(items.map((i) => i.orgId))];
  const done = await eachOrg(log, job, orgs, (orgId) =>
    oneByOne(
      items.filter((i) => i.orgId === orgId),
      work,
      ({ id }, err) => {
        log.error({ orgId, id, err }, `${job}.error`);
      },
    ),
  );
  return done.flat();
}

/** Both, whatever becomes of either: what went wrong is thrown when both are through. */
export async function both<A, B>(one: Promise<A>, other: Promise<B>): Promise<[A, B]> {
  await Promise.allSettled([one, other]);
  return Promise.all([one, other]);
}

/** Every customer with at least one place. */
export const orgsWithPlaces = async (db: Db): Promise<string[]> =>
  (
    await withoutTenant(db, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select distinct org_id as id from property where archived_at is null`,
      ),
    )
  ).map((r) => r.id);
