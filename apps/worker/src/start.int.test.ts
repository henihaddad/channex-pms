import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  createProperty,
  FakeBillingProvider,
  FakeLockProvider,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  SystemClock,
  type Crypto,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import {
  asSystem,
  DrizzleAriStore,
  DrizzlePropertyRepository,
  enqueueOutbox,
  rawRows,
  schema,
  sql,
  storeInboundWebhook,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { memoryLease, queueAriPush, runProvisioning } from "@pms/jobs";
import { createLogger } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { queuesOn } from "./container.js";
import { startWorker } from "./start.js";

const url = process.env.REDIS_URL;

/**
 * The worker of a self-hosted install as it runs there: database, outbox, Redis queue, processors.
 * Everything else about it is tested piece by piece; this says that the pieces are connected.
 */
describe.runIf(url)("the whole worker, over a real queue", () => {
  const ORG = Id.next();
  const prefix = `test-${Id.next()}`;
  const clock = new SystemClock();
  const log = createLogger({ level: "silent", service: "test" });
  const crypto: Crypto = {
    randomToken: () => randomBytes(8).toString("hex"),
    sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
    seal: async (p) => `s:${p}`,
    open: async (p) => p.slice(2),
  };
  const fake = new FakeProvider({ seed: 5, rules: [] }, 92_000);
  const night = (n: number) => clock.today("Europe/Lisbon").plusDays(n).toString();
  let handle: DbHandle;
  let redis: Redis;
  let queues: Record<string, Queue>;
  let stop: () => Promise<void>;
  let propertyId: string;
  let ids: Awaited<ReturnType<DrizzlePropertyRepository["idMap"]>>;

  beforeAll(async () => {
    handle = await createTestDb();
    await withoutTenant(handle.db, (tx) =>
      tx.insert(schema.organization).values({
        ...{ id: ORG, name: "Whole", slug: "whole", country: "PT", defaultCurrency: "EUR" },
      }),
    );
    const created = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            ...{ repo: new DrizzlePropertyRepository(tx, ORG), clock, orgId: ORG, horizonDays: 30 },
            webhookCredentials: async () => ({ token: "tok", secretSealed: "s:secret" }),
          },
          { title: "Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
        ),
    );
    if (!created.ok) throw created.error;
    propertyId = created.value.property.id;

    redis = new Redis(url!, { maxRetriesPerRequest: null });
    const own = queuesOn(redis, prefix);
    queues = own;
    stop = startWorker({
      wiring: {
        ...{ db: handle.db, provider: fake, clock, crypto, log, mailer: { send: async () => {} } },
        lock: new FakeLockProvider(),
        payments: new FakePaymentProvider(),
        payouts: new FakePayoutProvider(),
        billing: new FakeBillingProvider(),
        limiter: new TokenBucket(clock, { baseRatePerSecond: 50, burst: 50 }),
        breaker: new MemoryCircuitBreaker(clock),
        lease: memoryLease(),
        sha256Hex: (v) => crypto.sha256Hex(v),
        appUrl: "http://localhost",
        sellerCountry: "PT",
        realtime: null,
      },
      ...{ redis, queues: own, prefix, concurrency: 4, outboxEveryMs: 50 },
    });
    const at = { orgId: ORG, propertyId };
    await runProvisioning(
      { db: handle.db, provider: fake, clock, crypto, log, callbackBase: "https://pms.example" },
      at,
    );
    ids = await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).idMap(propertyId),
    );
    // what the web app does with a webhook (apps/web, webhooks/channex)
    fake.webhookSink = (w) =>
      asSystem(handle.db, ORG, async (tx) => {
        const stored = await storeInboundWebhook(tx, {
          ...{ orgId: ORG, propertyId, event: w.event, payload: w },
          dedupeKey: crypto.sha256Hex(JSON.stringify(w)),
        });
        if (stored.fresh)
          await enqueueOutbox(tx, {
            type: "webhook.received",
            orgId: ORG,
            aggregate: { kind: "property", id: propertyId as Id },
            payload: { webhookId: stored.id, propertyId, event: w.event },
            occurredAt: clock.now().toString(),
            dedupeKey: `webhook.received:${crypto.sha256Hex(JSON.stringify(w))}`,
          });
      });
  });
  afterAll(async () => {
    await stop();
    for (const q of Object.values(queues)) {
      await q.obliterate({ force: true });
      await q.close();
    }
    await redis.quit();
    await handle.close();
  });

  const open = (date: string) =>
    fake.ledger.ari.availability.get(`${ids.roomTypes[0]!.remote}|${date}`);
  const price = (date: string) =>
    fake.ledger.ari.restrictions.get(`${ids.ratePlans[0]!.remote}|${date}`)?.rate;
  const setPrice = (date: string, rate: number) =>
    asSystem(handle.db, ORG, async (tx) => {
      await new DrizzleAriStore(tx).setRateMany(
        propertyId,
        ORG,
        [{ ratePlanId: ids.ratePlans[0]!.local, date, values: { rate } }],
        "test",
      );
      await queueAriPush(tx, ORG, propertyId, clock.now().epochMilliseconds, "test");
    });
  /** What the channel shows, once it shows it (or what it still shows after ten seconds). */
  const soon = async <T>(read: () => T, wanted: T): Promise<T> => {
    for (let i = 0; i < 400 && read() !== wanted; i += 1)
      await new Promise((r) => setTimeout(r, 25));
    return read();
  };

  it("a new listing goes on sale", async () => {
    expect(await soon(() => open(night(10)), 1)).toBe(1);
  });

  it("a booking on one channel closes its nights on all of them", async () => {
    fake.emitBooking({
      propertyId: ids.property.remote,
      roomTypeId: ids.roomTypes[0]!.remote,
      ratePlanId: ids.ratePlans[0]!.remote,
      arrivalDate: night(10),
      departureDate: night(12),
      days: { [night(10)]: 10_000, [night(11)]: 10_000 },
    });
    await fake.flushWebhooks();
    expect(await soon(() => open(night(10)), 0)).toBe(0);
    expect([night(9), night(11), night(12)].map(open)).toEqual([1, 0, 1]);
    expect(fake.unackedRevisionIds()).toEqual([]);
    // and everybody else who follows a booking has done their part
    const followed = await rawRows<{ consumer: string }>(
      handle.db,
      sql`select consumer from processed_event where dedupe_key like 'booking.revision_applied:%'
        order by consumer`,
    );
    expect(followed.map((f) => f.consumer)).toEqual([
      "availability.derive",
      "guest_money.follow",
      "ops.replan",
    ]);
  });

  it("two prices changed one right after the other both reach the channel", async () => {
    await setPrice(night(3), 12_300);
    expect(await soon(() => price(night(3)), 12_300)).toBe(12_300);
    // the first is out: this one comes less than a second later
    await setPrice(night(4), 45_600);
    expect(await soon(() => price(night(4)), 45_600)).toBe(45_600);
  });
});
