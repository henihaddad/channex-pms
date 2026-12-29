import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { holdAutomaticAnswer } from "@/server/agent/answer-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `hold_automatic_answer`, same permission and audit. */
export const POST = withPermission.route(
  "message:send",
  restOptions(holdAutomaticAnswer),
  (ctx, input) => restRun(holdAutomaticAnswer, ctx, input),
);
