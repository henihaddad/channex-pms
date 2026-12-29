import { z } from "zod";
import { OF_MY_CLEAN, showPhoto } from "@/server/clean-photos";
import { withPermission } from "@/server/with-permission";

/** A photo of a clean of theirs (OPS-8), large. */
export const GET = withPermission.route<string>(
  "turnover:read_own",
  {
    scope: "organization",
    audit: false,
    // whoever has the clean, or took the photo (`OF_MY_CLEAN`)
    ownRows: true,
    input: (_req, params) => z.uuid().parse(params.id),
  },
  (ctx, id) => showPhoto(ctx, id, { mine: OF_MY_CLEAN }),
);
