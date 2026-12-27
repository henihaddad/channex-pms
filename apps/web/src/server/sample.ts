import { DrizzleOperatorRepository, rawRows, sql, withoutTenant } from "@pms/db";
import type { Id } from "@pms/core";
import { createSampleWorkspace } from "@pms/jobs";
import { memberships } from "./auth-flows";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { currentSession, setCurrentOrg } from "./session";

/**
 * The sample portfolio of a person (spec 12 §12.3b): one each, opened again rather than made
 * twice, and thrown away on request. It is an organization like any other, so every page shows
 * it with no special case; what it must not do is decided in `@pms/jobs` sample/sandbox.
 */

async function signedIn(): Promise<Id> {
  const session = await currentSession();
  if (!session) throw new HttpProblem(401, "unauthenticated", "Sign in required");
  return session.userId;
}

/** Open the person's sample portfolio, making it the first time (about ten seconds). */
export async function openSample(): Promise<void> {
  const userId = await signedIn();
  const mine = (await memberships(userId)).find((o) => o.sample);
  if (mine) {
    await setCurrentOrg(mine.orgId);
    return;
  }
  const c = await container();
  const made = await createSampleWorkspace(
    { db: c.db.db, clock: c.clock, crypto: c.crypto, log: c.log, mailer: c.mailer },
    { userId },
  );
  await setCurrentOrg(made.orgId as Id);
}

/** Work in another organization this person belongs to. */
export async function switchOrg(orgId: string): Promise<void> {
  const userId = await signedIn();
  const to = (await memberships(userId)).find((o) => o.orgId === orgId);
  if (!to) throw new HttpProblem(404, "not_found", "You are not a member of this organization");
  await setCurrentOrg(to.orgId);
}

/** Back to the person's own workspace, from the sample's banner. */
export async function leaveSample(): Promise<void> {
  const userId = await signedIn();
  const own = (await memberships(userId)).find((o) => !o.sample);
  if (own) await setCurrentOrg(own.orgId);
}

/** Delete the sample portfolio and go back. Only ever touches an organization flagged as one. */
export async function deleteSample(): Promise<void> {
  const userId = await signedIn();
  const c = await container();
  for (const o of (await memberships(userId)).filter((x) => x.sample)) {
    const [owner] = await withoutTenant(c.db.db, (tx) =>
      rawRows<{ ok: boolean }>(
        tx,
        sql`select true as ok from organization o join "grant" g on g.org_id = o.id
            where o.id = ${o.orgId} and coalesce((o.settings->>'sample')::boolean, false)
              and g.subject_type = 'user' and g.subject_id = ${userId} and g.role_key = 'org_owner' and g.revoked_at is null`,
      ),
    );
    if (!owner) continue;
    await withoutTenant(c.db.db, (tx) => new DrizzleOperatorRepository(tx).purgeTenant(o.orgId));
  }
  await leaveSample();
}
