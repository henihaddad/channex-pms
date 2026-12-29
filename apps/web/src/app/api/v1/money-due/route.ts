import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listMoneyDue } from "@/server/agent/money-ops";

/** Public API v1 (spec 04 §4.7a, spec 10 §10.4d): the same operation as the MCP tool `list_money_due`. */
export const GET = withPermission.route("folio:read", restOptions(listMoneyDue), (ctx, input) =>
  restRun(listMoneyDue, ctx, input),
);
