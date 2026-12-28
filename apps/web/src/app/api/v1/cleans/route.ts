import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { addCleanOp, listCleans } from "@/server/agent/work-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_cleans`, same permission. */
export const GET = withPermission.route("turnover:read", restOptions(listCleans), (ctx, input) =>
  restRun(listCleans, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `add_clean`, same permission and audit. */
export const POST = withPermission.route("turnover:assign", restOptions(addCleanOp), (ctx, input) =>
  restRun(addCleanOp, ctx, input),
);
