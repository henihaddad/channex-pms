import { currentOrgId, setCurrentOrg } from "@/server/session";
import type { ActorCtx } from "@/server/with-permission";

/**
 * On to the page an address in a mail or on a phone leads to. Whoever works for two companies lands
 * in the one it is about.
 */
export async function goes(ctx: Pick<ActorCtx, "orgId">, path: string): Promise<Response> {
  if ((await currentOrgId()) !== ctx.orgId) await setCurrentOrg(ctx.orgId);
  return new Response(null, { status: 303, headers: { location: path } });
}
