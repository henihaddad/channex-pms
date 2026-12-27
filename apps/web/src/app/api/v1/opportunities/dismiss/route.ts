import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { dismissOpportunities } from "@/server/agent/opportunity-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `dismiss_opportunities`, same permission and audit. */
export const POST = withPermission.route(
  "ari:bulk_execute",
  restOptions(dismissOpportunities),
  (ctx, input) => restRun(dismissOpportunities, ctx, input),
);
