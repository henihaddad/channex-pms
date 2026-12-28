import { evaluate, mayGive, type Grant, type Permission, type SystemRole } from "@pms/authz";
import { DrizzleIdentityRepository, evaluated } from "@pms/db";
import type { ActorCtx } from "./with-permission";

const NO_GROUPS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** The right to something in the whole organization; one's own rows only is none here (RBAC-10). */
export const overTheWhole =
  (grants: readonly Grant[], orgId: string, now?: string) =>
  (permission: Permission): boolean => {
    const d = evaluate({
      grants,
      permission,
      target: { kind: "organization", id: orgId },
      graph: { orgId, groupProperties: NO_GROUPS },
      ...(now ? { now } : {}),
    });
    return d.allow && !d.rowFilter;
  };

const grantsOf = async (ctx: Pick<ActorCtx, "tx" | "userId" | "actor">): Promise<Grant[]> =>
  evaluated(
    await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject(
      ctx.actor.type === "service_account" ? "service_account" : "user",
      ctx.userId,
    ),
  );

/**
 * What whoever is asking may do across the organization, looked up once per request: a page
 * offers only the buttons that would work, and an action that touches a second thing (the taxes
 * next to the fees) asks for that right too. An API key has the permissions written on it.
 */
export async function rightsOf(
  ctx: Pick<ActorCtx, "tx" | "orgId" | "userId" | "actor">,
): Promise<(permission: Permission) => boolean> {
  return overTheWhole(await grantsOf(ctx), ctx.orgId);
}

/** The roles they may give to somebody, or take from them (RBAC-11). */
export async function givingOf(
  ctx: Pick<ActorCtx, "tx" | "orgId" | "userId" | "actor">,
): Promise<(role: SystemRole) => boolean> {
  const grants = await grantsOf(ctx);
  return (role) => mayGive(grants, role, { orgId: ctx.orgId, groupProperties: NO_GROUPS });
}
