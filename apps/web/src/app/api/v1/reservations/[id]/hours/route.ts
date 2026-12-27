import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { agreeHoursOp } from "@/server/agent/conversation-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `agree_hours`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(agreeHoursOp),
  (ctx, input) => restRun(agreeHoursOp, ctx, input),
);
