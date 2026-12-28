import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { updateQuote } from "@/server/agent/quote-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `update_quote`, same permission and audit. */
export const POST = withPermission.route("booking:create", restOptions(updateQuote), (ctx, input) =>
  restRun(updateQuote, ctx, input),
);
