import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { tryAutomaticAnswer } from "@/server/agent/answer-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `try_automatic_answer`, same permission and audit. */
export const GET = withPermission.route(
  "template:read",
  restOptions(tryAutomaticAnswer),
  (ctx, input) => restRun(tryAutomaticAnswer, ctx, input),
);
