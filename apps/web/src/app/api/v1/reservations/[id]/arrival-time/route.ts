import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { setArrivalTime } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_arrival_time`, same permission and audit. */
export const PUT = withPermission.route("note:create", restOptions(setArrivalTime), (ctx, input) =>
  restRun(setArrivalTime, ctx, input),
);
