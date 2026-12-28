import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { updateRepair } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `update_repair`, same permission and audit. */
export const POST = withPermission.route(
  "maintenance:update",
  restOptions(updateRepair),
  (ctx, input) => restRun(updateRepair, ctx, input),
);
