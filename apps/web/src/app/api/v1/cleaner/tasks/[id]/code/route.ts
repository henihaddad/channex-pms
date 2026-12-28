import { z } from "zod";
import { withPermission } from "@/server/with-permission";
import { codeAtClean, type CodeAtClean } from "@/server/ops";

const schema = z.object({ codeId: z.uuid(), set: z.boolean() });

/** The next guest's code is on the door (OPS-16), from the phone's queue (OPS-6): twice is once. */
export const POST = withPermission.route<CodeAtClean>(
  "turnover:complete",
  {
    scope: "organization",
    // at a clean of their own, or for whoever plans the cleans (`codeAtClean`)
    ownRows: true,
    input: async (req, params) => ({
      taskId: z.uuid().parse(params.id),
      ...schema.parse(await req.json()),
    }),
    subject: (i) => ({ kind: "door", id: i.codeId }),
  },
  async (ctx, input) => Response.json(await codeAtClean(ctx, input)),
);
