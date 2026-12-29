import { z } from "zod";
import { showPhoto } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

/** A photo of something broken, for the office (spec 08 §8.8). */
export const GET = withPermission.route<string>(
  "maintenance:read",
  {
    scope: "organization",
    audit: false,
    input: (_req, params) => z.uuid().parse(params.id),
  },
  (ctx, id) => showPhoto(ctx, id, { broken: true }),
);
