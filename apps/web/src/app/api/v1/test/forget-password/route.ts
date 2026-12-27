import { DrizzleIdentityRepository, withoutTenant } from "@pms/db";
import { container } from "@/server/container";
import { notFound, unauthorized } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { currentSession } from "@/server/session";
import { testHooksEnabled } from "@/server/test-hooks";

/** PMS_TEST_HOOKS=1 only: as if this browser had typed its password an hour ago (spec 02 §2.6). */
export const POST = publicRoute("test_hook", async () => {
  if (!testHooksEnabled()) throw notFound();
  const session = await currentSession();
  if (!session) throw unauthorized();
  const c = await container();
  await withoutTenant(c.db.db, (tx) =>
    new DrizzleIdentityRepository(tx).updateSession(session.sessionId, { stepUpAt: null }),
  );
  return Response.json({ ok: true });
});
