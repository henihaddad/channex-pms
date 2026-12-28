import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getFees, setFees } from "@/server/agent/fee-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_fees`, same permission and audit. */
export const GET = withPermission.route("yield_rule:read", restOptions(getFees), (ctx, input) =>
  restRun(getFees, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_fees`, same permission and audit. */
export const PUT = withPermission.route("yield_rule:update", restOptions(setFees), (ctx, input) =>
  restRun(setFees, ctx, input),
);
