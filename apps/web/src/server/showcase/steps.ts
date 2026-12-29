import { Id } from "@pms/core";
import { asSystem, DrizzleIdentityRepository, rawRows, sql, withoutTenant } from "@pms/db";
import { container, type WebContainer } from "../container";
import { HttpProblem, notFound } from "../errors";
import { seedSubscription } from "./billing";
import { openCompany } from "./company";
import { PASSWORD, seedLatest } from "./latest";
import { seedPeople, seedPlaces } from "./seed";

export type ShowcaseStep =
  /** A new account in Portugal, to fill. */
  | { step: "account"; email: string }
  | { step: "places"; orgId: string }
  | { step: "people"; orgId: string; pastDays?: number; futureDays?: number }
  | { step: "latest"; orgId: string };

/**
 * One step of the sample portfolio. After the places the drain hook has to run, which makes them known
 * to the pretend channel; at the end it sends the calendar there. `pnpm sample` does it all.
 */
export async function showcaseStep(body: ShowcaseStep, origin: string): Promise<object> {
  const c = await container();
  if (!c.fake) throw notFound();
  if (body.step === "account") return openAccount(c, body.email);
  const { orgId } = body;
  const [member] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ userId: string }>(
      tx,
      sql`select user_id as "userId" from org_membership where org_id = ${orgId} order by created_at limit 1`,
    ),
  );
  if (!member) throw notFound();
  const input = { orgId, userId: member.userId };
  const fake = c.fake;
  const made = await asSystem(c.db.db, orgId, async (tx) => {
    if (body.step === "places") return { places: await seedPlaces(c, tx, { ...input, origin }) };
    if (body.step === "latest") return seedLatest(c, tx, { ...input, fake });
    return seedPeople(c, tx, {
      ...input,
      pastDays: Math.min(body.pastDays ?? 400, 500),
      futureDays: Math.min(body.futureDays ?? 150, 300),
    });
  });
  // a database without a server never counts its rows by itself, and guesses badly until it has
  if (body.step === "people" && c.db.driver === "pglite") await c.db.db.execute(sql`analyze`);
  return made;
}

/** The company with its owner, who signs in with the address and the password of every login here. */
async function openAccount(c: WebContainer, email: string): Promise<object> {
  const [orgId, userId] = [Id.next(), Id.next()];
  const passwordHash = await c.hasher.hash(PASSWORD);
  await asSystem(c.db.db, orgId, async (tx) => {
    const repo = new DrizzleIdentityRepository(tx);
    if (await repo.findUserByEmail(email)) throw new HttpProblem(422, "email_taken", "Taken");
    await repo.createUser({
      ...{ id: userId, email, name: "Maya Costa", locale: "en", passwordHash },
      ...{ totpSecretSealed: null, totpEnabled: false, failedLoginCount: 0 },
      ...{ lockedUntil: null, lastLoginAt: null },
    });
    await openCompany(c, tx, { orgId, userId, slug: `saudade-${Date.now().toString(36)}` });
    await seedSubscription(c, tx, { orgId, today: c.clock.today("Europe/Lisbon"), email });
  });
  return { orgId, email, password: PASSWORD };
}
