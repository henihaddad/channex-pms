import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { undoChange } from "@/server/agent/ops";

/**
 * CAL-4, BULK-2: server-backed undo of a recorded operation; the MCP tool is `undo_change`. The
 * property (query or JSON body) is the scope, so it resolves without a database round trip.
 */
export const POST = withPermission.route(
  "ari:bulk_execute",
  restOptions(undoChange),
  (ctx, input) => restRun(undoChange, ctx, input),
);
