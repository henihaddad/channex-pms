import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { byCharacter, Id, type DomainEvent } from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  drainOutbox,
  enqueueOutbox,
  schema,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { QUEUES, type QueueName } from "@pms/runtime";
import { bullPublisher, routeEvent } from "./outbox-publisher.js";

/**
 * The self-hosted worker against a real Redis: what the application writes into the outbox has to
 * arrive in a queue. BullMQ refuses ids it does not like, and an event it refuses stays behind.
 */
const url = process.env.REDIS_URL;
describe.skipIf(!url)("events reach their BullMQ queue", () => {
  const ORG = Id.next();
  const PROP = Id.next();
  let handle: DbHandle;
  let redis: Redis;
  let queues: Record<QueueName, Queue>;

  beforeAll(async () => {
    handle = await createTestDb();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(schema.organization)
        .values({ id: ORG, name: "O", slug: "o", country: "PT", defaultCurrency: "EUR" }),
    );
    redis = new Redis(url!, { maxRetriesPerRequest: null });
    const prefix = `test-${randomUUID()}`;
    queues = Object.fromEntries(
      Object.values(QUEUES).map((name) => [name, new Queue(name, { connection: redis, prefix })]),
    ) as Record<QueueName, Queue>;
  });
  afterAll(async () => {
    for (const q of Object.values(queues)) {
      await q.obliterate({ force: true });
      await q.close();
    }
    await redis.quit();
    await handle.close();
  });

  // one key of every shape the application writes
  const EVENTS: ReadonlyArray<[type: string, key: string]> = [
    ["booking.revision_applied", `booking.revision_applied:${Id.next()}`],
    ["booking.extra_agreed", `booking.extra_agreed:${Id.next()}:confirmed`],
    ["webhook.received", `webhook.received:${Id.next()}`],
    ["message.deliver", `message.deliver:${Id.next()}`],
    ["message.sync", `message.sync:${PROP}:353374712`],
    ["ari.changed", `ari.changed:${PROP}:1766873560000:771`],
    ["thread.close", `thread.close:${Id.next()}:autopilot:2026-12-27T22:12:42.106Z`],
    ["notify.task_changed", `notify:task_changed:{"taskId":"${Id.next()}"}:1766873560000`],
    ["notify.extra_clash", `notify:extra_clash:${Id.next()}:${Id.next()}:12:00:15:00`],
    ["request.resolve", `request.resolve:${Id.next()}`],
    ["payout.execute", `payout.execute:${Id.next()}`],
  ];

  it("whatever their key looks like, each of them once", async () => {
    await withTenant(handle.db, { orgId: ORG, actor: { type: "system", id: "t" } }, async (tx) => {
      for (const [type, dedupeKey] of EVENTS)
        await enqueueOutbox(tx, {
          orgId: ORG,
          type,
          aggregate: { kind: "property", id: PROP },
          payload: { type },
          dedupeKey,
          occurredAt: "2026-12-27T22:12:42.106Z",
        } satisfies Omit<DomainEvent, "id">);
    });
    const publisher = bullPublisher(queues);
    expect(await drainOutbox(handle.db, publisher)).toBe(EVENTS.length);
    expect(await drainOutbox(handle.db, publisher)).toBe(0);
    for (const queue of new Set(EVENTS.map(([type]) => routeEvent(type).queue))) {
      const waiting = await queues[queue].getJobs(["waiting", "prioritized"]);
      expect(waiting.map((j) => (j.data as DomainEvent).dedupeKey).sort(byCharacter)).toEqual(
        EVENTS.filter(([type]) => routeEvent(type).queue === queue)
          .map(([, key]) => key)
          .sort(byCharacter),
      );
    }
  });
});
