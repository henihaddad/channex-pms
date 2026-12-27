import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getChannelPrices, setChannelMarkup } from "@/server/agent/channel-price-ops";

/** Public API v1 (spec 04 §4.7a): the same operations as the MCP tools, same permission and audit. */
export const GET = withPermission.route(
  "yield_rule:read",
  restOptions(getChannelPrices),
  (ctx, input) => restRun(getChannelPrices, ctx, input),
);

export const PUT = withPermission.route(
  "yield_rule:update",
  restOptions(setChannelMarkup),
  (ctx, input) => restRun(setChannelMarkup, ctx, input),
);
