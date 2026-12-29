import { listAt, MINE, ownPage } from "@/server/notices";
import { withPermission } from "@/server/with-permission";
import { goes } from "./goes";

/** The whole list, opened from a phone or a mail that speaks of several. */
export const GET = withPermission.route(
  "notification:manage_own",
  {
    ...MINE,
    otherwise: ownPage,
    input: (req) => listAt(req.nextUrl.searchParams.get("org")),
    org: (i) => i.org,
  },
  (ctx, { list }) => goes(ctx, list),
);
