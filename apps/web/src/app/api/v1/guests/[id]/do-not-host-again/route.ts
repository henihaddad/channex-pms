import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { setDoNotHostAgain } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_do_not_host_again`, same permission and audit. */
export const PUT = withPermission.route(
  "booking:modify",
  restOptions(setDoNotHostAgain),
  (ctx, input) => restRun(setDoNotHostAgain, ctx, input),
);
