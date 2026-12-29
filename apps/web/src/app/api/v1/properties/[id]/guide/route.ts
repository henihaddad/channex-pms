import { withPermission } from "@/server/with-permission";
import { restOptions, restRun } from "@/server/agent/op";
import { writeInGuide } from "@/server/agent/guide-ops";

/** Public API v1 (spec 04 §4.7a): the same operation as the MCP tool `write_in_guide`, same permission and audit. */
export const PUT = withPermission.route(
  "property:publish_content",
  restOptions(writeInGuide),
  (ctx, input) => restRun(writeInGuide, ctx, input),
);
