import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { loadEarlierReservations } from "@/server/agent/channel-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `load_earlier_reservations`, same permission and audit. */
export const POST = withPermission.route(
  "channel:activate",
  restOptions(loadEarlierReservations),
  (ctx, input) => restRun(loadEarlierReservations, ctx, input),
);
