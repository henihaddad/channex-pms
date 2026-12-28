import { withPermission } from "@/server/with-permission";
import { myRepairs } from "@/server/repairs";

/** The repairs of whoever is asking (spec 08 §8.7), kept on the phone for when there is no signal. */
export const GET = withPermission.route<void>(
  "maintenance:read",
  { scope: "organization", audit: false, ownRows: true, input: () => undefined },
  async (ctx) =>
    Response.json({ repairs: await myRepairs(ctx) }, { headers: { "cache-control": "no-store" } }),
);
