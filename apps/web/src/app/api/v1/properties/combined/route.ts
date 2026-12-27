import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listCombinedListings, setCombinedListing } from "@/server/agent/sold-once-ops";

/** Public API v1 (spec 04 §4.7a): the same operations as the MCP tools, same permission and audit. */
export const GET = withPermission.route(
  "room_type:read",
  restOptions(listCombinedListings),
  (ctx, input) => restRun(listCombinedListings, ctx, input),
);

export const PUT = withPermission.route(
  "room_type:update",
  restOptions(setCombinedListing),
  (ctx, input) => restRun(setCombinedListing, ctx, input),
);
