import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listPriceSuggestions } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_price_suggestions`, same permission and audit. */
export const GET = withPermission.route(
  "yield_rule:read",
  restOptions(listPriceSuggestions),
  (ctx, input) => restRun(listPriceSuggestions, ctx, input),
);
