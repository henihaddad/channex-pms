import { withPermission } from "@/server/with-permission";
import { nightQuerySchema } from "@/api/schemas";
import { nightDetails } from "@/server/night";

/** One night of one rate plan (spec 06 CAL-8, §6.5c): its price, why smart pricing sees it as it does, and its history. */
export const GET = withPermission.route(
  "ari:read",
  {
    scope: "organization",
    audit: false,
    input: (req) => nightQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams)),
  },
  async (ctx, q) =>
    Response.json(await nightDetails(ctx, q.ratePlanId, q.date), {
      headers: { "cache-control": "no-store" },
    }),
);
