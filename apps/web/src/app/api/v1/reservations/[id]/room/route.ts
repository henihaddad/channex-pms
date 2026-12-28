import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { assignRoom } from "@/server/agent/stay-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `assign_room`, same permission and audit. */
export const POST = withPermission.route(
  "booking:assign_unit",
  restOptions(assignRoom),
  (ctx, input) => restRun(assignRoom, ctx, input),
);
