import { asSystem, enqueueOutbox, storeInboundWebhook, type Db } from "@pms/db";
import type { Clock, Crypto, Id, WebhookNotice } from "@pms/core";

/**
 * One durable insert, then somebody else's work (HOOK-1): the notice as far as we need it, once
 * (HOOK-2), and the event that has the worker look at it.
 */
export async function receiveWebhook(
  { db, clock, crypto }: { db: Db; clock: Clock; crypto: Pick<Crypto, "sha256Hex"> },
  at: { orgId: string; propertyId: string },
  notice: WebhookNotice,
): Promise<{ id: string; fresh: boolean }> {
  const { event, subject, timestamp, kept } = notice;
  const dedupeKey = crypto.sha256Hex(`${event}|${at.propertyId}|${subject}|${timestamp}`);
  return asSystem(db, at.orgId, async (tx) => {
    const stored = await storeInboundWebhook(tx, { ...at, event, payload: kept, dedupeKey });
    if (stored.fresh)
      await enqueueOutbox(tx, {
        type: "webhook.received",
        orgId: at.orgId as Id,
        aggregate: { kind: "property", id: at.propertyId as Id },
        payload: { webhookId: stored.id, propertyId: at.propertyId, event },
        occurredAt: clock.now().toString(),
        dedupeKey: `webhook.received:${dedupeKey}`,
      });
    return stored;
  });
}
