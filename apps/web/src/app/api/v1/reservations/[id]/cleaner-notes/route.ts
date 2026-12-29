import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { tellCleaners } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `tell_cleaners`, same permission and audit. */
export const POST = withPermission.route("note:create", restOptions(tellCleaners), (ctx, input) =>
  restRun(tellCleaners, ctx, input),
);
