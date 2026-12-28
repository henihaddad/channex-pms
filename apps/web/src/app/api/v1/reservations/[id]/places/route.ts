import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { findOtherPlaces } from "@/server/agent/move-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `find_other_places`, same permission and audit. */
export const GET = withPermission.route(
  "booking:read",
  restOptions(findOtherPlaces),
  (ctx, input) => restRun(findOtherPlaces, ctx, input),
);
