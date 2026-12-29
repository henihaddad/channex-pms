import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { takeOpportunity } from "@/server/agent/opportunity-ops";

/** Public API v1 (spec 04 §4.7a, spec 11 §11.8): the same operation as the MCP tool `take_opportunity`. */
export const POST = withPermission.route(
  "ari:update_restriction",
  restOptions(takeOpportunity),
  (ctx, input) => restRun(takeOpportunity, ctx, input),
);
