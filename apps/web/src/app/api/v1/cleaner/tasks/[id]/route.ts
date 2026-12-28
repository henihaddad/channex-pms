import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { updateTask, type TaskUpdate } from "@/server/ops";

const schema = z.object({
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

/** Offline queue target (OPS-6): an update that comes twice, or late, does no harm. */
export const PATCH = withPermission.route<TaskUpdate>(
  "turnover:complete",
  {
    scope: "organization",
    ownRows: true,
    input: async (req, params) => ({
      taskId: String(params.id),
      ...schema.parse(await req.json()),
    }),
    subject: (i) => ({ kind: "turnover_task", id: i.taskId }),
  },
  async (ctx, input) => Response.json(await updateTask(ctx, input)),
);
