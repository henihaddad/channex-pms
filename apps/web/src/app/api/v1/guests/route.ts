import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { findGuests } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `find_guests`, same permission and audit. */
export const GET = withPermission.route("booking:read", restOptions(findGuests), (ctx, input) =>
  restRun(findGuests, ctx, input),
);
