import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { sendCheckInLink } from "@/server/agent/check-in-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `send_check_in_link`, same permission and audit. */
export const POST = withPermission.route(
  "message:send",
  restOptions(sendCheckInLink),
  (ctx, input) => restRun(sendCheckInLink, ctx, input),
);
