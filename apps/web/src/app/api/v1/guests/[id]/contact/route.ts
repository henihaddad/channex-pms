import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { getGuestContact } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `get_guest_contact`, same permission and audit. */
export const GET = withPermission.route(
  "booking:read_pii",
  restOptions(getGuestContact),
  (ctx, input) => restRun(getGuestContact, ctx, input),
);
