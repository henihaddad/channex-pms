import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { applyOpportunitiesOp } from "@/server/agent/opportunity-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `apply_opportunities`, same permission and audit. */
export const POST = withPermission.route(
  "ari:bulk_execute",
  restOptions(applyOpportunitiesOp),
  (ctx, input) => restRun(applyOpportunitiesOp, ctx, input),
);
