import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listPaymentRequests } from "@/server/agent/payment-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_payment_requests`, same permission and audit. */
export const GET = withPermission.route(
  "folio:read",
  restOptions(listPaymentRequests),
  (ctx, input) => restRun(listPaymentRequests, ctx, input),
);
