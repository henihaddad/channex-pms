import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { putPricesBackOp } from "@/server/agent/pricing-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `put_prices_back`, same permission and audit. */
export const POST = withPermission.route(
  "ari:update_rate",
  restOptions(putPricesBackOp),
  (ctx, input) => restRun(putPricesBackOp, ctx, input),
);
