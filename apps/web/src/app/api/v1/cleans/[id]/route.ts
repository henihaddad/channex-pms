import { assignCleanOp } from "@/server/agent/cleaning-ops";
import { restOptions, restRun } from "@/server/agent/op";
import { withPermission } from "@/server/with-permission";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `assign_clean`, same permission and audit. */
export const POST = withPermission.route(
  "turnover:assign",
  restOptions(assignCleanOp),
  (ctx, input) => restRun(assignCleanOp, ctx, input),
);
