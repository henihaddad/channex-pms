"use server";

import { withPermission } from "@/server/with-permission";
import { portfolioZone } from "@/server/portfolio-day";
import { activity, actors, type ActivityQuery } from "@/server/activity";

/** A page of the log with everybody who can stand in it. */
export const loadActivity = withPermission<
  [ActivityQuery],
  Awaited<ReturnType<typeof activity>> & Awaited<ReturnType<typeof actors>> & { zone: string }
>("audit:read", { scope: "organization", audit: false }, async (ctx, query) => ({
  ...(await activity(ctx, query)),
  ...(await actors(ctx)),
  zone: await portfolioZone(ctx),
}));

export const verifyAudit = withPermission<
  [],
  { ok: boolean; checked: number; brokenAtSeq?: number }
>("audit:read", { scope: "organization", audit: false }, async (ctx) =>
  ctx.audit.verify(ctx.orgId),
);
