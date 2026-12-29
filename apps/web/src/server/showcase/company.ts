import { Id } from "@pms/core";
import { DrizzleAuditWriter, DrizzleIdentityRepository, sql, type Tx } from "@pms/db";
import type { WebContainer } from "../container";

/** So many days ago the company began, a day before the first of its places (spec 12 §12.3b). */
const BEGAN = 661;
const NAME = "Saudade Stays";

/** The company itself: in business for two years, so nothing about it is on trial. */
export async function openCompany(
  c: Pick<WebContainer, "clock" | "sha256Hex">,
  tx: Tx,
  { orgId, userId, slug }: { orgId: Id; userId: Id; slug: string },
): Promise<void> {
  const repo = new DrizzleIdentityRepository(tx);
  await repo.createOrganization({
    ...{ id: orgId, name: NAME, slug, country: "PT", defaultCurrency: "EUR" },
    ...{ locale: "en", state: "active" },
  });
  await repo.createGrant({
    ...{ id: Id.next(), orgId, subjectType: "user", subjectId: userId, roleKey: "org_owner" },
    ...{ customRoleId: null, scopeType: "organization", scopeId: orgId, overrides: null },
    ...{ expiresAt: null, createdBy: userId },
  });
  const began = `${c.clock.today("Europe/Lisbon").minusDays(BEGAN).toString()}T08:12:00Z`;
  await tx.execute(sql`update organization set created_at = ${began} where id = ${orgId}`);
  await tx.execute(
    sql`update "grant" set created_at = ${began} where org_id = ${orgId} and subject_id = ${userId}`,
  );
  await tx.execute(
    sql`update org_membership set created_at = ${began} where org_id = ${orgId} and user_id = ${userId}`,
  );
  await new DrizzleAuditWriter(tx, c.sha256Hex).append({
    ...{ orgId, actor: { type: "user", id: userId }, action: "org:create", surface: "web" },
    ...{ subject: { kind: "organization", id: orgId }, after: { name: NAME, slug } },
    occurredAt: began,
  });
}
