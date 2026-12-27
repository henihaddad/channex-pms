import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { cancelMessage } from "@/server/agent/conversation-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `cancel_message`, same permission and audit. */
export const POST = withPermission.route("message:send", restOptions(cancelMessage), (ctx, input) =>
  restRun(cancelMessage, ctx, input),
);
