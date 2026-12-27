import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listDoubleBookings } from "@/server/agent/sold-once-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_double_bookings`, same permission and audit. */
export const GET = withPermission.route(
  "booking:read",
  restOptions(listDoubleBookings),
  (ctx, input) => restRun(listDoubleBookings, ctx, input),
);
