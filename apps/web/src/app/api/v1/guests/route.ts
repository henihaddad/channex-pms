import { withPermission } from "@/server/with-permission";
import { findGuests } from "@/server/agent/guest-ops";
import { restOptions, restRun } from "@/server/agent/op";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `find_guests`, same permission and audit. */
export const GET = withPermission.route("booking:read", restOptions(findGuests), (ctx, input) =>
  restRun(findGuests, ctx, input),
);
