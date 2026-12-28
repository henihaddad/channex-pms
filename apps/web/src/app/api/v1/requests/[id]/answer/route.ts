import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { answerBookingRequest } from "@/server/agent/request-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `answer_booking_request`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(answerBookingRequest),
  (ctx, input) => restRun(answerBookingRequest, ctx, input),
);
