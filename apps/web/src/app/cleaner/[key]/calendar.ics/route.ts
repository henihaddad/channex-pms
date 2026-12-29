import { cleansFeed } from "@/server/clean-calendar";
import { theLink } from "@/server/link";
import { withPermission } from "@/server/with-permission";

/** CLN-6: somebody's cleans for the calendar of their phone, which asks again by itself. */
export const GET = withPermission.route(
  "turnover:read_own",
  { scope: "organization", audit: false, ownRows: true, input: () => theLink() },
  async (ctx, link) =>
    new Response(await cleansFeed(ctx, link), {
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": 'inline; filename="cleans.ics"',
        "cache-control": "private, no-cache",
      },
    }),
);
