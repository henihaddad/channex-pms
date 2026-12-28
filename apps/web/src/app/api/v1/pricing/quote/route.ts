import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { quoteStay } from "@/server/agent/ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `quote_stay`, same permission and audit. */
export const GET = withPermission.route("ari:read", restOptions(quoteStay), (ctx, input) =>
  restRun(quoteStay, ctx, input),
);
