import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { addGuestNote } from "@/server/agent/guest-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `add_guest_note`, same permission and audit. */
export const POST = withPermission.route("note:create", restOptions(addGuestNote), (ctx, input) =>
  restRun(addGuestNote, ctx, input),
);
