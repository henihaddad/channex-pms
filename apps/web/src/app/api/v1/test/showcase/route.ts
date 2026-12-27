import { rawRows, sql, withoutTenant } from "@pms/db";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { seedPeople, seedPlaces } from "@/server/showcase/seed";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: fills an organization with a lived-in sample portfolio (ten places,
 * thirteen months of stays, conversations, reviews, owners, crews), for screenshots, demos and
 * end-to-end tests. `step: "places"` first, then the drain hook to provision, then `"people"`.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  if (!c.fake) throw notFound();
  const body = (await req.json()) as {
    orgId: string;
    step: "places" | "people";
    pastDays?: number;
    futureDays?: number;
  };
  const [member] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ user_id: string }>(
      tx,
      sql`select user_id from org_membership where org_id = ${body.orgId} order by created_at limit 1`,
    ),
  );
  if (!member) throw notFound();
  const input = { orgId: body.orgId, userId: member.user_id };
  const result =
    body.step === "places"
      ? { places: await seedPlaces(c, { ...input, origin: new URL(req.url).origin }) }
      : await seedPeople(c, c.fake, {
          ...input,
          pastDays: Math.min(body.pastDays ?? 400, 500),
          futureDays: Math.min(body.futureDays ?? 150, 300),
        });
  return Response.json(result, { status: 201 });
});
