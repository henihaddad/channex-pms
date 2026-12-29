import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { undoChange } from "@/server/agent/opportunity-ops";

/**
 * CAL-4, BULK-2: server-backed undo of a recorded operation; the MCP tool is `undo_change`. The
 * property is the scope, so it resolves without a database round trip: from the query, as the
 * console and the SDK say it, or from a JSON body like every other operation.
 */
export const POST = withPermission.route(
  "ari:bulk_execute",
  {
    ...restOptions(undoChange),
    input: async (req, params) => {
      const propertyId = req.nextUrl.searchParams.get("propertyId");
      const said = propertyId === null ? ((await req.json()) as object) : { propertyId };
      return undoChange.schema.parse({ ...said, undoId: params.id });
    },
  },
  (ctx, input) => restRun(undoChange, ctx, input),
);
