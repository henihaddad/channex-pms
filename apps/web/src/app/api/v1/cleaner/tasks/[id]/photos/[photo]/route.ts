import { z } from "zod";
import { removePhoto } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

/** A photo taken by mistake, of a clean that is not finished yet (OPS-8). */
export const DELETE = withPermission.route<{ taskId: string; id: string }>(
  "turnover:complete",
  {
    scope: "organization",
    // of a clean of their own, or for whoever plans the cleans (`theirClean`)
    ownRows: true,
    input: (_req, params) => ({
      taskId: z.uuid().parse(params.id),
      id: z.uuid().parse(params.photo),
    }),
    subject: (i) => ({ kind: "clean_photo", id: i.taskId }),
  },
  async (ctx, input) => {
    await removePhoto(ctx, input);
    return new Response(null, { status: 204 });
  },
);
