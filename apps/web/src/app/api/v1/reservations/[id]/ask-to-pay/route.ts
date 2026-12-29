import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { askGuestToPay } from "@/server/agent/money-ops";

/** Public API v1 (spec 04 §4.7a, spec 10 PAY-13): the same operation as the MCP tool `ask_guest_to_pay`. */
export const POST = withPermission.route("folio:update", restOptions(askGuestToPay), (ctx, input) =>
  restRun(askGuestToPay, ctx, input),
);
