import { z } from "zod";
import { OF_MY_REPAIR, showPhoto } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

/** What is broken, for whoever repairs it (spec 08 §8.8). */
export const GET = withPermission.route<string>(
  "maintenance:read",
  {
    scope: "organization",
    audit: false,
    // whoever was given the repair (`OF_MY_REPAIR`)
    ownRows: true,
    input: (_req, params) => z.uuid().parse(params.id),
  },
  (ctx, id) => showPhoto(ctx, id, { mine: OF_MY_REPAIR, broken: true }),
);
