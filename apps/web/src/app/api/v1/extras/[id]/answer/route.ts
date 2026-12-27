import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { answerExtraRequest } from "@/server/agent/extras-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `answer_extra_request`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(answerExtraRequest),
  (ctx, input) => restRun(answerExtraRequest, ctx, input),
);
