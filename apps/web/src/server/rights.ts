import { SYSTEM_ROLE_TABLE, type Permission } from "@pms/authz";
import { DrizzleIdentityRepository } from "@pms/db";
import type { ActorCtx } from "./with-permission";

/**
 * What this person may do across the organization, asked once per request: a page offers only the
 * buttons that would work. It decides what is shown, never what is allowed: every action checks again.
 */
export async function rightsOf(
  ctx: Pick<ActorCtx, "tx" | "userId">,
): Promise<(permission: Permission) => boolean> {
  const grants = await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject(
    "user",
    ctx.userId,
  );
  const allowed = grants.flatMap((g) =>
    g.scopeType === "organization" && g.roleKey !== null
      ? [SYSTEM_ROLE_TABLE[g.roleKey as keyof typeof SYSTEM_ROLE_TABLE]?.allow]
      : [],
  );
  return (permission) => allowed.some((a) => a?.has(permission) ?? false);
}
