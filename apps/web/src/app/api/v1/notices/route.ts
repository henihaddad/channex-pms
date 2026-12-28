import { z } from "zod";
import { MINE, noticePage } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

const schema = z.object({ before: z.uuid().optional() });

/** The list behind the bell, the latest first; `before` is the last line the page has. */
export const GET = withPermission.route<z.infer<typeof schema>>(
  "notification:manage_own",
  { ...MINE, input: (req) => schema.parse(Object.fromEntries(req.nextUrl.searchParams)) },
  async (ctx, { before }) =>
    Response.json(await noticePage(ctx, before), { headers: { "cache-control": "no-store" } }),
);
