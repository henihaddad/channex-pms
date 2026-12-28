import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { createQuote, listQuotes } from "@/server/agent/quote-ops";

/** Public API v1 (spec 04 §4.7a): the same operations as the MCP tools `list_quotes` and `create_quote`, same permission and audit. */
export const GET = withPermission.route("booking:read", restOptions(listQuotes), (ctx, input) =>
  restRun(listQuotes, ctx, input),
);

export const POST = withPermission.route("booking:create", restOptions(createQuote), (ctx, input) =>
  restRun(createQuote, ctx, input),
);
