import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { explainPrice } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `explain_price`, same permission and audit. */
export const GET = withPermission.route(
  "yield_rule:read",
  restOptions(explainPrice),
  (ctx, input) => restRun(explainPrice, ctx, input),
);
