import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listOpportunities } from "@/server/agent/opportunity-ops";

/** Public API v1 (spec 04 §4.7a, spec 11 §11.8): the same operation as the MCP tool `list_opportunities`. */
export const GET = withPermission.route(
  "report:read",
  restOptions(listOpportunities),
  (ctx, input) => restRun(listOpportunities, ctx, input),
);
