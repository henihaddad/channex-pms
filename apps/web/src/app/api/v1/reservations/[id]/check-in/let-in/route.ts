import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { letGuestInOp } from "@/server/agent/check-in-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `let_guest_in`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(letGuestInOp),
  (ctx, input) => restRun(letGuestInOp, ctx, input),
);
