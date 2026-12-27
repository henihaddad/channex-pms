import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { applyPriceSuggestions } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `apply_price_suggestions`, same permission and audit. */
export const POST = withPermission.route(
  "ari:bulk_execute",
  restOptions(applyPriceSuggestions),
  (ctx, input) => restRun(applyPriceSuggestions, ctx, input),
);
