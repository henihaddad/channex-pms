import { apiKeyPermissions, type ApiKeyAccess } from "@pms/core";
import { PERMISSIONS } from "@pms/authz";
import { DrizzleIdentityRepository, mayEverywhere } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * The access level's permissions, narrowed to what the acting person holds at organization
 * scope: a key, or an app connected by sign-in, never does more than the person who made it
 * (spec 02 §2.5, no escalation by authoring; spec 04 §4.7a/b).
 */
export async function permissionsFor(ctx: ActorCtx, access: ApiKeyAccess): Promise<string[]> {
  const grants = await new DrizzleIdentityRepository(ctx.tx).listGrantsForSubject(
    "user",
    ctx.userId,
  );
  const now = (await container()).clock.now().toString();
  return apiKeyPermissions(access, PERMISSIONS).filter((p) =>
    mayEverywhere(grants, ctx.orgId, p, now),
  );
}
