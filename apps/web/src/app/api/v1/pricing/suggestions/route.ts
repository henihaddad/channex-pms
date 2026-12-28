import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getPriceSuggestions } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_price_suggestions`, same permission and audit. */
export const GET = withPermission.route(
  "yield_rule:read",
  restOptions(getPriceSuggestions),
  (ctx, input) => restRun(getPriceSuggestions, ctx, input),
);
