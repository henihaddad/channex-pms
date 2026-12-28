import { rawRows, sql, withoutTenant } from "@pms/db";
import { signUpFlow } from "../auth-flows";
import { container } from "../container";
import { notFound } from "../errors";
import { PASSWORD, seedLatest } from "./latest";
import { seedPeople, seedPlaces } from "./seed";

export type ShowcaseStep =
  /** A new account in Portugal, to fill. */
  | { step: "account"; email: string }
  | { step: "places"; orgId: string }
  | { step: "people"; orgId: string; pastDays?: number; futureDays?: number }
  | { step: "latest"; orgId: string };

/**
 * One step of the sample portfolio. Between two of them the drain hook has to run: the places are
 * made known to the pretend channel, then the bookings reach the calendar. `pnpm sample` does it all.
 */
export async function showcaseStep(body: ShowcaseStep, origin: string): Promise<object> {
  const c = await container();
  if (!c.fake) throw notFound();
  if (body.step === "account") {
    const { orgId } = await signUpFlow({
      name: "Maya Costa",
      email: body.email,
      password: PASSWORD,
      organizationName: "Saudade Stays",
      slug: `saudade-${Date.now().toString(36)}`,
      country: "PT",
      currency: "EUR",
    });
    return { orgId, email: body.email, password: PASSWORD };
  }
  const { orgId } = body;
  const [member] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ userId: string }>(
      tx,
      sql`select user_id as "userId" from org_membership where org_id = ${orgId} order by created_at limit 1`,
    ),
  );
  if (!member) throw notFound();
  const input = { orgId, userId: member.userId };
  if (body.step === "places") return { places: await seedPlaces(c, { ...input, origin }) };
  if (body.step === "latest") return seedLatest(c, c.fake, input);
  return seedPeople(c, c.fake, {
    ...input,
    pastDays: Math.min(body.pastDays ?? 400, 500),
    futureDays: Math.min(body.futureDays ?? 150, 300),
  });
}
