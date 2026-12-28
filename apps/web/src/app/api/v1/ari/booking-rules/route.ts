import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getBookingRules, setBookingRules } from "@/server/agent/rule-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_booking_rules`, same permission and audit. */
export const GET = withPermission.route(
  "yield_rule:read",
  restOptions(getBookingRules),
  (ctx, input) => restRun(getBookingRules, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_booking_rules`, same permission and audit. */
export const PUT = withPermission.route(
  "yield_rule:update",
  restOptions(setBookingRules),
  (ctx, input) => restRun(setBookingRules, ctx, input),
);
