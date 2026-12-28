import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getPriceHistory } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_price_history`, same permission and audit. */
export const GET = withPermission.route("ari:read", restOptions(getPriceHistory), (ctx, input) =>
  restRun(getPriceHistory, ctx, input),
);
