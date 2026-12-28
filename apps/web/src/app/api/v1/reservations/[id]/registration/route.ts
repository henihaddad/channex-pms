import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { markRegistrationSent } from "@/server/agent/check-in-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `mark_registration_sent`, same permission and audit. */
export const POST = withPermission.route(
  "booking:modify",
  restOptions(markRegistrationSent),
  (ctx, input) => restRun(markRegistrationSent, ctx, input),
);
