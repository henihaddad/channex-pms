import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { startConversation } from "@/server/agent/conversation-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `start_conversation`, same permission and audit. */
export const POST = withPermission.route(
  "message:send",
  restOptions(startConversation),
  (ctx, input) => restRun(startConversation, ctx, input),
);
