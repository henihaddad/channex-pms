import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { moveReservation } from "@/server/agent/stay-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `move_reservation`, same permission and audit. */
export const POST = withPermission.route(
  "booking:assign_unit",
  restOptions(moveReservation),
  (ctx, input) => restRun(moveReservation, ctx, input),
);
