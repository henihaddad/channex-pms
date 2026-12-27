import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { addCalendarLink, listCalendarLinks } from "@/server/agent/sold-once-ops";

/** Public API v1 (spec 04 §4.7a): the same operations as the MCP tools, same permission and audit. */
export const GET = withPermission.route(
  "channel:read",
  restOptions(listCalendarLinks),
  (ctx, input) => restRun(listCalendarLinks, ctx, input),
);

export const POST = withPermission.route(
  "channel:create",
  restOptions(addCalendarLink),
  (ctx, input) => restRun(addCalendarLink, ctx, input),
);
