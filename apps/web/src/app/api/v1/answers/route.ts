import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getAutomaticAnswers, setAutomaticAnswers } from "@/server/agent/answer-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_automatic_answers`, same permission and audit. */
export const GET = withPermission.route(
  "message:read",
  restOptions(getAutomaticAnswers),
  (ctx, input) => restRun(getAutomaticAnswers, ctx, input),
);

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `set_automatic_answers`, same permission and audit. */
export const PUT = withPermission.route(
  "automation:manage",
  restOptions(setAutomaticAnswers),
  (ctx, input) => restRun(setAutomaticAnswers, ctx, input),
);
