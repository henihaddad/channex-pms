import { listAt, MINE, noticeAt, openNotice, ownPage } from "@/server/notices";
import { withPermission } from "@/server/with-permission";
import { goes } from "../goes";

/** A notification opened from a phone or a mail: it is read, and leads where its next step is. */
export const GET = withPermission.route(
  "notification:manage_own",
  {
    ...MINE,
    otherwise: ownPage,
    input: async (_req, params) => {
      const at = await noticeAt(String(params.id));
      return { ...at, list: (await listAt(at.org)).list };
    },
    org: (i) => i.org,
  },
  // one that is gone by now leads to the list
  async (ctx, { id, org, list }) => goes(ctx, (org && (await openNotice(ctx, id))) ?? list),
);
