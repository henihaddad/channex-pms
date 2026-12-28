import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { runReport } from "@/server/agent/report-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `run_report`, same permission and audit. */
export const GET = withPermission.route("report:read", restOptions(runReport), (ctx, input) =>
  restRun(runReport, ctx, input),
);
