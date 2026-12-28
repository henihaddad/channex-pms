import { z } from "zod";
import { markSeen, MINE } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

const schema = z.object({
  /** The first line of the list they looked at: what came in after it stays new. */
  upTo: z.uuid().optional(),
  ids: z.array(z.uuid()).max(100).optional(),
  read: z.boolean().optional(),
});

/** Answers with what is still new. */
export const POST = withPermission.route<z.infer<typeof schema>>(
  "notification:manage_own",
  { ...MINE, kick: false, input: async (req) => schema.parse(await req.json()) },
  async (ctx, input) => Response.json({ unseen: await markSeen(ctx, input) }),
);
