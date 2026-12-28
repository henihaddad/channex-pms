import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getCheckIn } from "@/server/agent/check-in-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_check_in`, same permission. */
export const GET = withPermission.route("booking:read", restOptions(getCheckIn), (ctx, input) =>
  restRun(getCheckIn, ctx, input),
);
