import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { requestPayment } from "@/server/agent/payment-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `request_payment`, same permission and audit. */
export const POST = withPermission.route(
  "charge:create",
  restOptions(requestPayment),
  (ctx, input) => restRun(requestPayment, ctx, input),
);
