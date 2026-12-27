import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { setSmartPricing } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_smart_pricing`, same permission and audit. */
export const PUT = withPermission.route(
  "yield_rule:update",
  restOptions(setSmartPricing),
  (ctx, input) => restRun(setSmartPricing, ctx, input),
);
