import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getClean } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_clean`, same permission. */
export const GET = withPermission.route("turnover:read", restOptions(getClean), (ctx, input) =>
  restRun(getClean, ctx, input),
);
