import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { askGuestToPay } from "@/server/agent/money-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `ask_guest_to_pay`, same permission and audit. */
export const POST = withPermission.route("message:send", restOptions(askGuestToPay), (ctx, input) =>
  restRun(askGuestToPay, ctx, input),
);
