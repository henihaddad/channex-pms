import { withPermission } from "@/server/with-permission";
import { theyCame } from "@/server/my-work";
import { myRepairs } from "@/server/repairs";

/** The repairs of whoever is asking (spec 08 §8.7), kept on the phone for when there is no signal. */
export const GET = withPermission.route<void>(
  "maintenance:read",
  { scope: "organization", audit: false, ownRows: true, input: () => undefined },
  async (ctx) => {
    await theyCame(ctx);
    const repairs = await myRepairs(ctx);
    return Response.json({ repairs }, { headers: { "cache-control": "no-store" } });
  },
);
