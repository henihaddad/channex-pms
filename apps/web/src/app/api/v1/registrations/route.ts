import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listRegistrations } from "@/server/agent/check-in-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_registrations`, same permission. */
export const GET = withPermission.route(
  "booking:read",
  restOptions(listRegistrations),
  (ctx, input) => restRun(listRegistrations, ctx, input),
);
