import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { listReports } from "@/server/agent/report-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `list_reports`, same permission and audit. */
export const GET = withPermission.route("report:read", restOptions(listReports), (ctx, input) =>
  restRun(listReports, ctx, input),
);
