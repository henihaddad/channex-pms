import type { Clock } from "@pms/core";
import { asSystem, forgetPriceChanges, rawRows, sql, withoutTenant, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg } from "./each-org.js";

/** Thirteen months: this season can still be held against the last one (spec 13 §13.4). */
const KEPT_DAYS = 396;

/** Who changed which price longer ago than that is nobody's question any more (spec 06 CAL-8). */
export async function forgetOldPrices(deps: {
  db: Db;
  clock: Clock;
  log: Logger;
}): Promise<number> {
  const before = deps.clock
    .now()
    .subtract({ hours: KEPT_DAYS * 24 })
    .toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select distinct org_id as id from rate_change where changed_at < ${before}`,
    ),
  );
  const gone = await eachOrg(
    deps.log,
    "retention.prices",
    orgs.map((o) => o.id),
    (orgId) => asSystem(deps.db, orgId, (tx) => forgetPriceChanges(tx, before)),
  );
  return gone.reduce((n, k) => n + k, 0);
}
