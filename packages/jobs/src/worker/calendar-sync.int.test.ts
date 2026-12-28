import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeBillingProvider,
  FakeClock,
  FakeLockProvider,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  type Crypto,
  type RestrictionValues,
} from "@pms/core";
import { FakeProvider, type WebhookPayload } from "@pms/connectivity";
import {
  asSystem,
  drainOutbox,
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
import { createLogger, QUEUES, type QueueName } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { queueAriPush } from "../ari-events.js";
import { bookingEventsLeftBehind, listingsLeftBehind } from "../left-behind.js";
import { runProvisioning } from "../provisioning.js";
import { undoBulkOperation } from "../undo.js";
import { memoryLease } from "./lease.js";
import { routeEvent } from "./route.js";
import { buildWorkerDeps, handleQueueJob, type Enqueue, type WorkerWiring } from "./runtime.js";

/**
 * Spec 05 §5.4.4 and §5.4.6: what changes here reaches the channels, what somebody else changes
 * there is found and put back, and what got lost on the way is found again. The queue is a list in
 * memory; everything that runs on it is the worker's own.
 */
const ORG = Id.next();
const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const clock = new FakeClock(new Date().toISOString());
const night = (n: number) => clock.today("Europe/Lisbon").plusDays(n).toString();

let handle: DbHandle;
let fake: FakeProvider;
let w: WorkerWiring;
let at: Listing;

interface Listing {
  propertyId: string;
  plan: string;
  /** What Channex calls the plan and the room. */
  remote: { property: string; plan: string; room: string; roomHere: string };
}
interface Job {
  queue: QueueName;
  name: string;
  data: unknown;
  id: string;
  due: number;
}
let line: Job[] = [];
let known = new Set<string>();
const nowMs = () => clock.now().epochMilliseconds;
const enqueue: Enqueue = async (queue, name, data, opts = {}) => {
  const id = opts.jobId ?? Id.next();
  if (known.has(id)) return;
  known.add(id);
  line.push({ queue, name, data, id, due: nowMs() + (opts.delayMs ?? 0) });
};

/** Send what waits in the outbox, then run every job that is due, until there is nothing left. */
async function work(): Promise<void> {
  const deps = buildWorkerDeps(w);
  for (let round = 0; round < 200; round += 1) {
    const sent = await drainOutbox(handle.db, {
      publish: (e) => enqueue(routeEvent(e.type).queue, e.type, e, { jobId: e.dedupeKey }),
    });
    const next = line.findIndex((j) => j.due <= nowMs());
    if (next < 0) {
      if (sent > 0) continue;
      return;
    }
    const [job] = line.splice(next, 1);
    const { queue, name, data, id } = job!;
    const delay = async (ms: number): Promise<void> => {
      line.push({ ...job!, due: nowMs() + ms });
    };
    await handleQueueJob(w, deps, queue, name, data, { id, delay }, enqueue);
  }
  throw new Error("the queue never gets empty");
}
/** A job of the timetable, and everything that follows from it. */
async function runOnTime(name: "ari.sweep" | "events.sweep"): Promise<void> {
  await enqueue(QUEUES.system, name, { name });
  await work();
}

async function listing(title: string): Promise<Listing> {
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        ...{ repo: new DrizzlePropertyRepository(tx, ORG), clock, orgId: ORG, horizonDays: 40 },
        webhookCredentials: async () => ({ token: Id.next(), secretSealed: "s:secret" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  const propertyId = created.value.property.id;
  await runProvisioning(
    { db: handle.db, provider: fake, clock, crypto, log, callbackBase: "https://pms.example" },
    { orgId: ORG, propertyId },
  );
  await work();
  const ids = await inOrg((tx) => new DrizzlePropertyRepository(tx, ORG).idMap(propertyId));
  return {
    propertyId,
    plan: ids.ratePlans[0]!.local,
    remote: {
      property: ids.property.remote,
      plan: ids.ratePlans[0]!.remote,
      room: ids.roomTypes[0]!.remote,
      roomHere: ids.roomTypes[0]!.local,
    },
  };
}
const inOrg = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(handle.db, ORG, fn);
/** Somebody changes a night here; `lost` leaves out the event that would send it. */
const change = (date: string, values: RestrictionValues, lost = false) =>
  inOrg(async (tx) => {
    await new DrizzleAriStore(tx).setRateMany(
      at.propertyId,
      ORG,
      [{ ratePlanId: at.plan, date, values }],
      "test",
    );
    if (!lost) await queueAriPush(tx, ORG, at.propertyId, nowMs(), "test");
  });
/** What the channel shows for a night. */
const shown = (date: string) => fake.ledger.ari.restrictions.get(`${at.remote.plan}|${date}`);
const free = (date: string) => fake.ledger.ari.availability.get(`${at.remote.room}|${date}`);
const pushes = () => fake.ledger.calls.filter((c) => c.op === "push.restrictions").length;
/** Comparisons of the whole calendar; a push now and then reads back what it sent as well. */
const compared = () =>
  fake.ledger.calls.filter((c) => c.op === "readAri" && c.dedupeKey.startsWith("reconcile:"))
    .length;
/** Let time pass for the database as well, which keeps its own. */
const age = (table: "rate_day" | "outbox_event", minutes: number) =>
  withoutTenant(handle.db, (tx) =>
    tx.execute(
      table === "rate_day"
        ? sql`update rate_day set updated_at = updated_at - make_interval(mins => ${minutes})`
        : sql`update outbox_event set published_at = published_at - make_interval(mins => ${minutes})`,
    ),
  );
/** Somebody at the channel changes something a minute after our last push. */
async function elsewhere(meddle: () => void): Promise<void> {
  clock.advance({ minutes: 1 });
  meddle();
  await fake.flushWebhooks();
  await work();
}
const health = async () =>
  (
    await inOrg((tx) =>
      rawRows<{ drift: number | null; at: string | null }>(
        tx,
        sql`select (settings->>'lastDrift')::int as drift, settings->>'lastVerifiedAt' as at
          from property where id = ${at.propertyId}`,
      ),
    )
  )[0]!;

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx.insert(schema.organization).values({
      ...{ id: ORG, name: "Sync", slug: "sync", country: "PT", defaultCurrency: "EUR" },
    }),
  );
  fake = new FakeProvider({ seed: 11, rules: [] }, 91_000);
  fake.nowSource = () => clock.now().toString();
  // what the web app does with a webhook (apps/web, webhooks/channex)
  fake.webhookSink = (hook) => receive(hook);
});
afterAll(() => handle.close());
beforeEach(async () => {
  // the database writes when a night went out by its own clock: every test starts with that one
  clock.set(new Date().toISOString());
  [line, known] = [[], new Set()];
  w = {
    ...{ db: handle.db, provider: fake, clock, crypto, log, mailer: { send: async () => {} } },
    ...{ lock: new FakeLockProvider(), payments: new FakePaymentProvider() },
    ...{ payouts: new FakePayoutProvider(), billing: new FakeBillingProvider() },
    // the first of a listing's nights is pushed more often than a minute of the real limit allows
    limiter: new TokenBucket(clock, { baseRatePerSecond: 10, burst: 1000 }),
    breaker: new MemoryCircuitBreaker(clock),
    lease: memoryLease(),
    sha256Hex: (v) => crypto.sha256Hex(v),
    ...{ appUrl: "http://localhost", sellerCountry: "PT", realtime: null },
  };
  // the last test's own notices, before anybody else's
  fake.reportsPushes = false;
  await fake.flushWebhooks();
  at = await listing(`Loft ${Id.next()}`);
});

const receive = (hook: WebhookPayload | (Omit<WebhookPayload, "payload"> & { cut: true })) =>
  inOrg(async (tx) => {
    const key = crypto.sha256Hex(JSON.stringify(hook) + Id.next());
    const stored = await storeInboundWebhook(tx, {
      ...{ orgId: ORG, propertyId: at.propertyId, event: hook.event, payload: hook },
      dedupeKey: key,
    });
    await enqueueOutbox(tx, {
      type: "webhook.received",
      orgId: ORG,
      aggregate: { kind: "property", id: at.propertyId as Id },
      payload: { webhookId: stored.id, propertyId: at.propertyId, event: hook.event },
      occurredAt: clock.now().toString(),
      dedupeKey: `webhook.received:${key}`,
    });
  });

describe("what changes here reaches the channels (spec 05 §5.4.4)", () => {
  it("also what changes right after a push went out", async () => {
    await change(night(3), { rate: 12_300 });
    await work();
    expect(shown(night(3))?.rate).toBe(12_300);
    await change(night(4), { rate: 45_600 }); // in the same second
    await work();
    expect(shown(night(4))?.rate).toBe(45_600);
  });

  it("changes made before anything went out go together", async () => {
    const before = pushes();
    await change(night(3), { rate: 12_300 });
    await change(night(4), { rate: 45_600 });
    await change(night(3), { rate: 13_300 });
    await work();
    expect([shown(night(3))?.rate, shown(night(4))?.rate]).toEqual([13_300, 45_600]);
    expect(pushes() - before).toBe(1);
  });

  it("a maximum stay can be taken away, and comes back when that is undone", async () => {
    await change(night(5), { maxStay: 7 });
    await work();
    expect(shown(night(5))?.maxStay).toBe(7);

    const taken = [{ ratePlanId: at.plan, date: night(5), values: { maxStay: 0 } }];
    const operationId = Id.next();
    await inOrg(async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, ORG);
      const inverse = await repo.snapshot(taken);
      await repo.applyRateCells(at.propertyId, taken, "bulk");
      await repo.insertBulkOperation({
        ...{ id: operationId, propertyId: at.propertyId, input: {}, cellCount: 1, inverse },
      });
      await queueAriPush(tx, ORG, at.propertyId, nowMs(), "bulk");
    });
    await work();
    expect(shown(night(5))?.maxStay).toBe(0);

    await inOrg((tx) =>
      undoBulkOperation(tx, ORG, { operationId, propertyId: at.propertyId, nowMs: nowMs() }),
    );
    await work();
    expect(shown(night(5))?.maxStay).toBe(7);
  });

  it("undoing the first maximum stay of a night says that there is none", async () => {
    const given = [{ ratePlanId: at.plan, date: night(6), values: { maxStay: 7 } }];
    const inverse = await inOrg((tx) => new DrizzlePropertyRepository(tx, ORG).snapshot(given));
    expect(inverse[0]?.values).toEqual({ maxStay: 0 }); // never null, which Channex refuses
  });
});

describe("what got lost on the way is found (spec 05 §5.4.4)", () => {
  const left = async () =>
    (await listingsLeftBehind(handle.db, clock)).filter((l) => l.propertyId === at.propertyId);

  it("a night nobody sent goes out five minutes later", async () => {
    await change(night(7), { rate: 22_200 }, true);
    await work();
    expect(await left()).toEqual([]); // it may still be on its way
    await age("rate_day", 6);
    expect(await left()).toEqual([{ orgId: ORG, propertyId: at.propertyId }]);
    await runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).toBe(22_200);
    expect(await left()).toEqual([]);
  });

  it("but not what waits for a person, is over, or belongs to a listing that is not on sale", async () => {
    await change(night(7), { rate: 33_300 }, true);
    await age("rate_day", 6);
    const but = async (set: ReturnType<typeof sql>, back: ReturnType<typeof sql>) => {
      await withoutTenant(handle.db, (tx) => tx.execute(set));
      const found = (await left()).length;
      await withoutTenant(handle.db, (tx) => tx.execute(back));
      return found;
    };
    const cell = sql`where rate_plan_id = ${at.plan} and sync_state = 'pending'`;
    const plan = sql`where id = ${at.plan}`;
    const place = sql`where id = ${at.propertyId}`;
    expect(
      await but(
        sql`update rate_day set last_error = 'validation' ${cell}`,
        sql`update rate_day set last_error = null ${cell}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update rate_day set date = date - 30 ${cell}`,
        sql`update rate_day set date = date + 30 ${cell}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update rate_plan set archived_at = now() ${plan}`,
        sql`update rate_plan set archived_at = null ${plan}`,
      ),
    ).toBe(0);
    expect(
      await but(
        sql`update property set state = 'suspended' ${place}`,
        sql`update property set state = 'live' ${place}`,
      ),
    ).toBe(0);
    expect((await left()).length).toBe(1);
  });

  it("a push the sweep asked for does not wait for a channel that is away: the sweep comes again", async () => {
    await change(night(7), { rate: 44_400 }, true);
    await age("rate_day", 6);
    fake.plan.rules.push({ op: "push", fault: "outage" });
    await runOnTime("ari.sweep");
    fake.plan.rules.length = 0;
    expect(line).toEqual([]);
    expect(shown(night(7))?.rate).not.toBe(44_400);
    clock.advance({ minutes: 5 });
    known = new Set();
    await runOnTime("ari.sweep");
    expect(shown(night(7))?.rate).toBe(44_400);
  });

  it("a booking whose event was lost still closes its nights, a quarter of an hour later", async () => {
    fake.emitBooking({
      propertyId: at.remote.property,
      roomTypeId: at.remote.room,
      ratePlanId: at.remote.plan,
      arrivalDate: night(12),
      departureDate: night(14),
      days: { [night(12)]: 10_000, [night(13)]: 10_000 },
    });
    await enqueue(QUEUES.bookingProcess, "booking.poll", {
      ...{ orgId: ORG, propertyId: at.propertyId, reason: "poll" },
    });
    // the feed is read, and the queue forgets what follows
    const [poll] = line.splice(0);
    const never = async (): Promise<void> => {};
    await handleQueueJob(
      ...([w, buildWorkerDeps(w), poll!.queue, poll!.name, poll!.data] as const),
      { id: "poll", delay: never },
      enqueue,
    );
    await drainOutbox(handle.db, { publish: never });
    expect(free(night(12))).toBe(1);

    const mine = async () =>
      (await bookingEventsLeftBehind(handle.db, clock)).filter(
        (e) => (e.payload as { propertyId?: string }).propertyId === at.propertyId,
      ).length;
    expect(await mine()).toBe(0); // it may still be on its way
    await age("outbox_event", 16);
    expect(await mine()).toBe(1);
    await runOnTime("events.sweep");
    expect([night(11), night(12), night(13), night(14)].map(free)).toEqual([1, 0, 0, 1]);
    expect(await mine()).toBe(0);
  });
});

describe("what somebody else changes there is put back (spec 05 §5.4.6)", () => {
  it("our own pushes come back as notices, and nobody asks for a comparison", async () => {
    fake.reportsPushes = true;
    await change(night(3), { rate: 12_300, minStay: 2, maxStay: 9, closedToArrival: true });
    await work();
    expect(fake.pendingWebhookCount).toBe(1);
    const before = compared();
    // meanwhile the price changes again and goes out: the notice is older than that
    await change(night(3), { rate: 14_300 });
    await fake.flushWebhooks();
    await work();
    await fake.flushWebhooks();
    await work();
    expect(shown(night(3))?.rate).toBe(14_300);
    expect(compared()).toBe(before);
    expect(await health()).toEqual({ drift: null, at: null });
  });

  it("a price that is changed on Channex is ours again within minutes", async () => {
    await change(night(3), { rate: 12_300 });
    await work();
    await elsewhere(() => fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    expect(shown(night(3))?.rate).toBe(12_300);
    expect(await health()).toEqual({ drift: 1, at: clock.now().toString() });
  });

  it("so is a room that somebody opened", async () => {
    await elsewhere(() => fake.driftAvailability(at.remote.room, night(3), 5));
    expect(free(night(3))).toBe(1);
    expect(await health()).toMatchObject({ drift: 1 });
  });

  it("a second change within ten minutes waits, and one from before the last look is settled", async () => {
    await change(night(3), { rate: 12_300 });
    await work();
    await elsewhere(() => fake.driftRestriction(at.remote.plan, night(3), { rate: 99_900 }));
    const first = compared();
    await elsewhere(() => fake.driftRestriction(at.remote.plan, night(3), { rate: 88_800 }));
    expect(compared()).toBe(first);
    expect(line.map((j) => j.name)).toEqual(["ari.reconcile"]);
    clock.advance({ minutes: 8 });
    await work();
    expect(shown(night(3))?.rate).toBe(88_800);
    clock.advance({ minutes: 1 });
    await work();
    expect(shown(night(3))?.rate).toBe(12_300);
    expect(compared()).toBe(first + 1);

    // a notice that comes late, about something the comparison has seen
    await inOrg((tx) =>
      enqueueOutbox(tx, {
        type: "ari.reconcile",
        orgId: ORG,
        aggregate: { kind: "property", id: at.propertyId as Id },
        payload: { orgId: ORG, propertyId: at.propertyId, reason: "webhook" },
        occurredAt: clock.now().subtract({ minutes: 5 }).toString(),
        dedupeKey: `late:${Id.next()}`,
      }),
    );
    await work();
    expect(compared()).toBe(first + 1);
    expect(line).toEqual([]);
  });

  it("a notice too long to be kept is taken for a change, one about somebody else's plan is not", async () => {
    const about = (payload: Array<Record<string, unknown>>) =>
      receive({
        ...{ event: "ari", property_id: at.remote.property, user_id: null, payload },
        timestamp: clock.now().toString(),
      });
    await about([{ rate_plan_id: Id.next(), date: night(3), rate: "1.00" }]);
    await work();
    expect(await health()).toEqual({ drift: null, at: null });
    await receive({
      ...{ event: "ari", property_id: at.remote.property, user_id: null, cut: true },
      timestamp: clock.now().toString(),
    });
    await work();
    expect(await health()).toEqual({ drift: 0, at: clock.now().toString() });
  });

  it("at night a listing that agrees counts no difference, and one that does not is corrected", async () => {
    await change(night(3), { rate: 12_300, minStay: 3 });
    await work();
    const compare = async () => {
      await enqueue(QUEUES.reconcileAri, "reconcile", { orgId: ORG, propertyId: at.propertyId });
      await work();
      return (await health()).drift;
    };
    // Channex answers with every restriction there is; ours has two
    expect(await compare()).toBe(0);
    fake.ledger.ari.restrictions.get(`${at.remote.plan}|${night(3)}`)!.minStay = 1;
    fake.ledger.ari.availability.set(`${at.remote.room}|${night(4)}`, 0);
    expect(await compare()).toBe(2);
    expect([shown(night(3))?.minStay, free(night(4))]).toEqual([3, 1]);
    expect(await compare()).toBe(0);
  });

  it("a comparison that finds the channel busy asks again", async () => {
    fake.plan.rules.push({ op: "readAri", times: 1, fault: "429" });
    await enqueue(QUEUES.reconcileAri, "reconcile", { orgId: ORG, propertyId: at.propertyId });
    await work();
    expect(await health()).toEqual({ drift: null, at: null });
    expect(line).toHaveLength(1);
    clock.advance({ minutes: 2 });
    await work();
    expect(await health()).toMatchObject({ drift: 0 });
  });
});
