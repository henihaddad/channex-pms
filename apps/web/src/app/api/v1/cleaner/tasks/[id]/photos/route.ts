import { z } from "zod";
import { addPhoto, photoBytes, type PhotoFromClean } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

const schema = z.object({
  photo: z.uuid(),
  item: z.string().min(1).max(80).optional(),
  problem: z.uuid().optional(),
  taken: z.string().max(40),
});

/** A photo taken at a clean (OPS-8), from the phone's queue (OPS-6): the picture is the body. */
export const POST = withPermission.route<PhotoFromClean>(
  "turnover:complete",
  {
    scope: "organization",
    // at a clean of their own, or for whoever plans the cleans (`theirClean`)
    ownRows: true,
    input: async (req, params) => {
      const q = schema.parse(Object.fromEntries(req.nextUrl.searchParams));
      return {
        ...{ taskId: z.uuid().parse(params.id), id: q.photo, taken: q.taken },
        ...{ item: q.item ?? null, problem: q.problem ?? null, bytes: await photoBytes(req) },
      };
    },
    // the photo itself says who took it and when; forty lines a clean would bury the log
    audit: false,
  },
  async (ctx, input) => Response.json(await addPhoto(ctx, input), { status: 201 }),
);
