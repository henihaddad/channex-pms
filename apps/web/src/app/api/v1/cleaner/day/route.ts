import { withPermission } from "@/server/with-permission";
import { theyCame } from "@/server/my-work";
import { myDay } from "@/server/ops";

/** The cleaner app's day (spec 08 §8.7), cached on the phone for offline use (OPS-6). */
export const GET = withPermission.route<{ date: string | null }>(
  "turnover:read_own",
  {
    scope: "organization",
    audit: false,
    ownRows: true,
    input: (req) => ({ date: req.nextUrl.searchParams.get("date") }),
  },
  async (ctx, { date }) => {
    await theyCame(ctx);
    return Response.json(await myDay(ctx, date), { headers: { "cache-control": "no-store" } });
  },
);
