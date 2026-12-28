import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getAutopilot, setAutopilot } from "@/server/agent/autopilot-ops";

/** Public API v1 (spec 04 §4.7a): the same operations as the MCP tools `get_autopilot` and `set_autopilot`, same permission and audit. */
export const GET = withPermission.route("message:read", restOptions(getAutopilot), (ctx, input) =>
  restRun(getAutopilot, ctx, input),
);
export const PUT = withPermission.route(
  "automation:manage",
  restOptions(setAutopilot),
  (ctx, input) => restRun(setAutopilot, ctx, input),
);
