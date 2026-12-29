import { messageFile } from "@/server/message-files";
import { withPermission } from "@/server/with-permission";

/** A photo or a document out of a guest conversation (spec 09 MSG-30). */
export const GET = withPermission.route<{ id: string }>(
  "message:read",
  {
    scope: "organization",
    // whoever opens a conversation sees its pictures: one line per picture says nothing more
    audit: false,
    input: (_req, params) => ({ id: String(params.id) }),
  },
  (ctx, input, req) => messageFile(ctx, input.id, req.headers.get("if-none-match")),
);
