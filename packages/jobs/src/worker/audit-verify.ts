import { asSystem, DrizzleAuditWriter, rawRows, sql, type Db } from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg } from "../each-org.js";

/** Weekly: recompute every org's audit chain and report breaks (spec 13 §13.1). */
export async function verifyAllAuditChains(
  db: Db,
  sha256Hex: (s: string) => string,
  log: Logger,
): Promise<Array<{ orgId: string; ok: boolean; brokenAtSeq?: number }>> {
  const orgs = await rawRows<{ id: string }>(db, sql`select id from organization`);
  return eachOrg(
    log,
    "audit.verify",
    orgs.map((o) => o.id),
    async (orgId) => {
      const v = await asSystem(db, orgId, (tx) =>
        new DrizzleAuditWriter(tx, sha256Hex).verify(orgId),
      );
      return {
        orgId,
        ok: v.ok,
        ...(v.brokenAtSeq !== undefined ? { brokenAtSeq: v.brokenAtSeq } : {}),
      };
    },
  );
}
