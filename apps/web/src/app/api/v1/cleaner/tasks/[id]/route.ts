import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { aboutClean, type CannotDo, type TaskUpdate } from "@/server/ops";

const update = z.object({
  state: z.enum(["accepted", "on_site", "done"]),
  progress: z
    .array(z.object({ key: z.string(), done: z.boolean(), photoRef: z.string().optional() }))
    .optional(),
  photos: z
    .array(
      z.object({
        ref: z.string(),
        takenAt: z.string(),
        lat: z.number().optional(),
        lng: z.number().optional(),
      }),
    )
    .optional(),
  notes: z.string().optional(),
});
const cannot = z.object({
  state: z.literal("declined"),
  why: z.string().trim().max(500).optional(),
});
const schema = z.discriminatedUnion("state", [update, cannot]);

/** Where the phone's queue lands (OPS-6): how far a clean is, or that somebody cannot do it (CLN-5). */
export const PATCH = withPermission.route<TaskUpdate | CannotDo>(
  "turnover:complete",
  {
    scope: "organization",
    // the task's own cleaner, or whoever plans the cleans (`aboutClean`)
    ownRows: true,
    input: async (req, params) => ({
      taskId: z.uuid().parse(params.id),
      ...schema.parse(await req.json()),
    }),
    subject: (i) => ({
      kind: i.state === "declined" ? "declined_clean" : "turnover_task",
      id: i.taskId,
    }),
    // an illness is nobody's business in a log that is kept for years
    redact: ["why"],
  },
  async (ctx, input) => Response.json(await aboutClean(ctx, input)),
);
