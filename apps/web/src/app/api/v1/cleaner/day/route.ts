import { z } from "zod";
import { CLEANS_AHEAD_DAYS } from "@pms/core";
import { given } from "@/api/given";
import { withPermission } from "@/server/with-permission";
import { theyCame } from "@/server/my-work";
import { myDay, type DayAsked } from "@/server/ops";

const schema = z.object({
  date: z.iso.date().optional(),
  ahead: given(z.number().int().min(0).max(CLEANS_AHEAD_DAYS)).default(0),
});

/** The cleaner app's day (spec 08 §8.7) and what comes after it, kept on the phone (OPS-6). */
export const GET = withPermission.route<DayAsked>(
  "turnover:read_own",
  {
    scope: "organization",
    audit: false,
    ownRows: true,
    input: (req) => schema.parse(Object.fromEntries(req.nextUrl.searchParams)),
  },
  async (ctx, asked) => {
    await theyCame(ctx);
    return Response.json(await myDay(ctx, asked), { headers: { "cache-control": "no-store" } });
  },
);
