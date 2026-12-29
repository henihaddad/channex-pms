import { z } from "zod";
import { showPhoto } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

/** A photo of a clean, for the office (OPS-8). */
export const GET = withPermission.route<string>(
  "turnover:read",
  {
    scope: "organization",
    audit: false,
    input: (_req, params) => z.uuid().parse(params.id),
  },
  (ctx, id) => showPhoto(ctx, id),
);
