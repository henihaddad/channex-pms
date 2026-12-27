import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listExtraRequests } from "@/server/agent/extras-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_extra_requests`, same permission. */
export const GET = withPermission.route(
  "booking:read",
  restOptions(listExtraRequests),
  (ctx, input) => restRun(listExtraRequests, ctx, input),
);
