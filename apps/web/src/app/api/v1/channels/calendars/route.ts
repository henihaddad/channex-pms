import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { addCalendarLink, listCalendarLinks } from "@/server/agent/calendar-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_calendar_links`, same permission and audit. */
export const GET = withPermission.route(
  "channel:read",
  restOptions(listCalendarLinks),
  (ctx, input) => restRun(listCalendarLinks, ctx, input),
);

/** The same operation as the MCP tool `add_calendar_link`, same permission and audit. */
export const POST = withPermission.route(
  "channel:create",
  restOptions(addCalendarLink),
  (ctx, input) => restRun(addCalendarLink, ctx, input),
);
