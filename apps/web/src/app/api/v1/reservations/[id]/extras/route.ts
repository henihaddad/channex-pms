import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { addStayExtra, getStayExtras } from "@/server/agent/extras-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_stay_extras`, same permission. */
export const GET = withPermission.route("booking:read", restOptions(getStayExtras), (ctx, input) =>
  restRun(getStayExtras, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `add_stay_extra`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(addStayExtra),
  (ctx, input) => restRun(addStayExtra, ctx, input),
);
