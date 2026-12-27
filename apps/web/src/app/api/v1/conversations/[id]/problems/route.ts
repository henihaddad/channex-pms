import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { reportProblemOp } from "@/server/agent/conversation-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `report_problem`, same permission and audit. */
export const POST = withPermission.route(
  "maintenance:create",
  restOptions(reportProblemOp),
  (ctx, input) => restRun(reportProblemOp, ctx, input),
);
