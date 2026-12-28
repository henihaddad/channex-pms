import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { changeReservationDates } from "@/server/agent/stay-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `change_reservation_dates`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(changeReservationDates),
  (ctx, input) => restRun(changeReservationDates, ctx, input),
);
