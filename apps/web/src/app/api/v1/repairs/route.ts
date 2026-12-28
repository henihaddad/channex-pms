import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listRepairs, openRepair } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_repairs`, same permission. */
export const GET = withPermission.route(
  "maintenance:read",
  restOptions(listRepairs),
  (ctx, input) => restRun(listRepairs, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `open_repair`, same permission and audit. */
export const POST = withPermission.route(
  "maintenance:create",
  restOptions(openRepair),
  (ctx, input) => restRun(openRepair, ctx, input),
);
