import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { assignClean } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `assign_clean`, same permission and audit. */
export const POST = withPermission.route(
  "turnover:assign",
  restOptions(assignClean),
  (ctx, input) => restRun(assignClean, ctx, input),
);
