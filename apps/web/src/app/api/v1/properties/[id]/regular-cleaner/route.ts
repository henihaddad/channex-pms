import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { setRegularCleaner } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_regular_cleaner`, same permission and audit. */
export const PUT = withPermission.route(
  "turnover:assign",
  restOptions(setRegularCleaner),
  (ctx, input) => restRun(setRegularCleaner, ctx, input),
);
