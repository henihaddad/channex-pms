import { listAt, MINE, ownPage } from "@/server/notices";
import { withPermission } from "@/server/with-permission";
import { goes } from "../goes";

/** "Choose what reaches you", at the foot of every such mail. */
export const GET = withPermission.route(
  "notification:manage_own",
  {
    ...MINE,
    otherwise: ownPage,
    input: (req) => listAt(req.nextUrl.searchParams.get("org")),
    org: (i) => i.org,
  },
  (ctx, { settings }) => goes(ctx, settings),
);
