import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { combineListingsOp } from "@/server/agent/move-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `combine_listings`, same permission and audit. */
export const POST = withPermission.route(
  "room_type:update",
  restOptions(combineListingsOp),
  (ctx, input) => restRun(combineListingsOp, ctx, input),
);
