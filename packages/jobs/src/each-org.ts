import { rawRows, sql, withoutTenant, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";

/**
 * A nightly run over every customer. What goes wrong for one of them stays theirs: the log says
 * whose run failed and the others still get theirs.
 */
export async function eachOrg(
  log: Logger,
  job: string,
  orgs: readonly string[],
  run: (orgId: string) => Promise<void>,
): Promise<void> {
  for (const orgId of orgs)
    try {
      await run(orgId);
    } catch (e) {
      log.error({ orgId, job, err: e instanceof Error ? e.message : String(e) }, "org.run.failed");
    }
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
