import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { ticksSoFar, type TicksSoFar } from "@/server/ops";

const schema = z.object({
  progress: z.array(z.object({ key: z.string(), done: z.boolean() })).max(200),
});

/** The list as it is ticked so far (OPS-20): the office sees how far a clean is while it goes on. */
export const PUT = withPermission.route<TicksSoFar>(
  "turnover:complete",
  {
    scope: "organization",
    // the task's own cleaner, or whoever plans the cleans (`theirClean`)
    ownRows: true,
    input: async (req, params) => ({
      taskId: z.uuid().parse(params.id),
      ...schema.parse(await req.json()),
    }),
    // the log has the whole list once, when the clean is finished
    audit: false,
    kick: false,
  },
  async (ctx, input) => Response.json(await ticksSoFar(ctx, input)),
);
