import { apiKeyPermissions, type ApiKeyAccess } from "@pms/core";
import { PERMISSIONS } from "@pms/authz";
import type { ActorCtx } from "./with-permission";
import { rightsOf } from "./rights";

/**
 * The access level's permissions, narrowed to what the acting person holds in full across the
 * organization: a key, or an app connected by sign-in, never does more than the person who made it
 * (spec 02 §2.5, no escalation by authoring; spec 04 §4.7a/b).
 */
export async function permissionsFor(ctx: ActorCtx, access: ApiKeyAccess): Promise<string[]> {
  return apiKeyPermissions(access, PERMISSIONS).filter(await rightsOf(ctx));
}
