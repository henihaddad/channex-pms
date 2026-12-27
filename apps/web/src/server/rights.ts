import { SYSTEM_ROLE_TABLE, type Permission } from "@pms/authz";
import { DrizzleIdentityRepository } from "@pms/db";
import type { ActorCtx } from "./with-permission";

/**
 * What whoever is asking may do across the organization, looked up once per request: a page
 * offers only the buttons that would work, and an action that touches a second thing (the taxes
 * next to the fees) asks for that right too. An API key has the permissions written on it.
 */
export async function rightsOf(
  ctx: Pick<ActorCtx, "tx" | "userId" | "actor">,
): Promise<(permission: Permission) => boolean> {
  const grants = (
    await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject(
      ctx.actor.type === "service_account" ? "service_account" : "user",
      ctx.userId,
    )
  ).filter((g) => g.scopeType === "organization");
  return (permission) =>
    grants.some((g) => {
      if (g.overrides?.deny?.includes(permission)) return false;
      const role = g.roleKey as keyof typeof SYSTEM_ROLE_TABLE | null;
      return (
        g.overrides?.allow?.includes(permission) === true ||
        (role !== null && (SYSTEM_ROLE_TABLE[role]?.allow.has(permission) ?? false))
      );
    });
}
