import { z } from "zod";
import { look, MINE, type Look } from "@/server/notices";
import { withPermission } from "@/server/with-permission";

const schema = z.object({
  /** Somebody is at this page: it is in front and was touched in the last minutes. */
  active: z.boolean(),
  /** The address they are on, to know the conversation they have open. */
  at: z.string().max(2_000),
  /** Seconds since the page was opened: what came before is in the bell's figure already. */
  openFor: z.int().min(0),
});

/** Every open page asks this twice a minute: the figure on the bell, and what just came in. */
export const POST = withPermission.route<z.infer<typeof schema>>(
  "notification:manage_own",
  { ...MINE, kick: false, input: async (req) => schema.parse(await req.json()) },
  async (ctx, input) => Response.json((await look(ctx, input)) satisfies Look),
);
