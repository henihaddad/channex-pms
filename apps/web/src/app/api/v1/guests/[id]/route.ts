import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getGuest } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_guest`, same permission and audit. */
export const GET = withPermission.route("booking:read", restOptions(getGuest), (ctx, input) =>
  restRun(getGuest, ctx, input),
);
