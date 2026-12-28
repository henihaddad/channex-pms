import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { problemAtClean, type ProblemAtClean } from "@/server/repairs";

/** The phone names the problem itself, so one sent twice after a lost answer is one problem. */
const schema = z.object({ id: z.uuid(), description: z.string().trim().min(1).max(2000) });

/** What a cleaner finds broken (spec 08 §8.7), from the phone's queue (OPS-6). */
export const POST = withPermission.route<ProblemAtClean>(
  "maintenance:create",
  {
    scope: "organization",
    // at a clean of their own, or for whoever plans the cleans (`problemAtClean`)
    ownRows: true,
    input: async (req, params) => ({
      taskId: z.uuid().parse(params.id),
      ...schema.parse(await req.json()),
    }),
    subject: (i) => ({ kind: "turnover_task", id: i.taskId }),
  },
  async (ctx, input) => Response.json(await problemAtClean(ctx, input), { status: 201 }),
);
