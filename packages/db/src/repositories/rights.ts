import { evaluate, PERMISSIONS, type Grant, type Permission, type RoleKey } from "@pms/authz";
import { sql } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";

/** Whether somebody may do something here, or on one property. */
export type Rights = (
  userId: string,
  permission: Permission,
  propertyId?: string | null,
) => boolean;

/**
 * What these people may do now, for work that happens while nobody is signed in: a mail or a
 * phone must not tell somebody who left the team, or whose role changed, what the console no
 * longer shows them. Rights to their own things only (`⊙` in spec 02 §2.4) do not count.
 */
export async function rightsOf(
  tx: Tx,
  orgId: string,
  userIds: readonly string[],
  nowIso: string,
): Promise<Rights> {
  if (userIds.length === 0) return () => false;
  const grants = await rawRows<{
    userId: string;
    role: RoleKey;
    kind: Grant["scope"]["kind"];
    id: string;
    overrides: unknown;
    expiresAt: string | null;
  }>(
    tx,
    sql`select subject_id as "userId", role_key as role, scope_type as kind, scope_id as id, overrides,
          to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "expiresAt"
        from "grant" where org_id = ${orgId} and subject_type = 'user' and revoked_at is null and role_key is not null
          and subject_id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(userIds)}::jsonb))`,
  );
  const groups = await rawRows<{ groupId: string; propertyId: string }>(
    tx,
    sql`select group_id as "groupId", property_id as "propertyId" from property_group_membership where org_id = ${orgId}`,
  );
  const groupProperties = new Map<string, Set<string>>();
  for (const g of groups)
    groupProperties.set(
      g.groupId,
      (groupProperties.get(g.groupId) ?? new Set<string>()).add(g.propertyId),
    );
  const own = new Map<string, Grant[]>();
  for (const g of grants)
    own.set(g.userId, [
      ...(own.get(g.userId) ?? []),
      {
        role: g.role,
        scope: { kind: g.kind, id: g.id },
        ...(g.overrides ? { overrides: g.overrides } : {}),
        expiresAt: g.expiresAt,
      },
    ]);
  return (userId, permission, propertyId = null) => {
    const d = evaluate({
      grants: own.get(userId) ?? [],
      permission,
      target:
        propertyId === null
          ? { kind: "organization", id: orgId }
          : { kind: "property", id: propertyId },
      graph: { orgId, groupProperties },
      now: nowIso,
    });
    return d.allow && d.rowFilter === undefined;
  };
}

/** Everything somebody may do in the whole organization now. */
export async function rightsEverywhere(
  tx: Tx,
  orgId: string,
  userId: string,
  nowIso: string,
): Promise<ReadonlySet<Permission>> {
  const may = await rightsOf(tx, orgId, [userId], nowIso);
  return new Set(PERMISSIONS.filter((p) => may(userId, p)));
}
