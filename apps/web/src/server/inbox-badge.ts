import { cache } from "react";
import { asSystem, DrizzleMessagingRepository, rawRows, sql } from "@pms/db";
import { container } from "./container";

/**
 * MSG-2: how many conversations wait for a reply, and how many are late, for the global nav: the
 * number the inbox itself opens with. A read of counts only, no bodies.
 */
async function inboxBadgeUncached(
  orgId: string,
  userId: string,
): Promise<{ waiting: number; breaching: number; reviewsToAnswer: number }> {
  try {
    const c = await container();
    return await asSystem(c.db.db, orgId, async (tx) => {
      const counts = await new DrizzleMessagingRepository(tx, orgId, c.crypto).counts(
        userId,
        new Date().toISOString(),
      );
      // "Reviews · 2" on the Inbox tabs: reviews still waiting for a reply the channel accepts
      const [r] = await rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from review where org_id = ${orgId} and response_state = 'pending'`,
      );
      return {
        waiting: counts.needsReply,
        breaching: counts.breaching,
        reviewsToAnswer: Number(r?.n ?? 0),
      };
    });
  } catch {
    return { waiting: 0, breaching: 0, reviewsToAnswer: 0 };
  }
}

/** Once per request: the layout and the page share it (React `cache`). */
export const inboxBadge = cache(inboxBadgeUncached);
