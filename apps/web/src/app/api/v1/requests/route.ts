import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listBookingRequests } from "@/server/agent/request-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_booking_requests`, same permission. */
export const GET = withPermission.route(
  "booking:read",
  restOptions(listBookingRequests),
  (ctx, input) => restRun(listBookingRequests, ctx, input),
);
