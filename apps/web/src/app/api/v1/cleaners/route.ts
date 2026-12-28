import { listCleaners } from "@/server/agent/cleaning-ops";
import { restOptions, restRun } from "@/server/agent/op";
import { withPermission } from "@/server/with-permission";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_cleaners`, same permission. */
export const GET = withPermission.route(
  "turnover:assign",
  restOptions(listCleaners),
  (ctx, input) => restRun(listCleaners, ctx, input),
);
