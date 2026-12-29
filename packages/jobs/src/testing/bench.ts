import {
  createProperty,
  FakeBillingProvider,
  FakeCalendarReader,
  FakeClock,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  readNotice,
  type PushSender,
} from "@pms/core";
import { FakeProvider, type WebhookPayload } from "@pms/connectivity";
import {
  asSystem,
  drainOutbox,
  DrizzlePropertyRepository,
  schema,
  withoutTenant,
  withTenant,
  type DbHandle,
  type OutboxPublisher,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { createCrypto, createLogger, DEV_MASTER_KEY, QUEUES, type QueueName } from "@pms/runtime";
import { MemoryCircuitBreaker, TokenBucket } from "@pms/sync";
import { runProvisioning } from "../provisioning.js";
import { receiveWebhook } from "../receive-webhook.js";
import { adoptRemoteProperty } from "../take-over.js";
import { memoryLease } from "../worker/lease.js";
import { routeEvent } from "../worker/route.js";
import {
  buildWorkerDeps,
  handleQueueJob,
  type Enqueue,
  type WorkerWiring,
} from "../worker/runtime.js";

/** Nobody reads these messages on a phone. */
const noPush: PushSender = {
  newKey: async () => ({ publicKey: "pub", privateKey: "priv" }),
  send: async () => "gone",
};

/** One home on Channex: what it is called here and there. */
export interface Listing {
  propertyId: string;
  plan: string;
  room: string;
  remote: { property: string; plan: string; room: string };
}

interface Job {
  queue: QueueName;
  name: string;
  data: unknown;
  id: string;
  due: number;
}

/**
 * A whole worker in memory: the queue is a list, Channex is the fake one, and everything that runs
 * on it is the worker's own, with the receiver of the web app in front. One organization in a
 * database of its own.
 */
export class Bench {
  readonly orgId = Id.next();
  readonly clock = new FakeClock(new Date().toISOString());
  readonly crypto = createCrypto(DEV_MASTER_KEY);
  readonly log = createLogger({ level: "silent", service: "test" });
  /** What nobody has run yet: jobs that are due later. */
  line: Job[] = [];
  worker: WorkerWiring;
  /** By what Channex calls the property: a notice says whom it is about. */
  private readonly listings = new Map<string, Listing>();
  private readonly known = new Set<string>();

  private constructor(
    private readonly handle: DbHandle,
    readonly fake: FakeProvider,
  ) {
    this.worker = this.wiring();
  }

  /** `seed`: revision numbers are unique in the whole installation, so every test file has its own. */
  static async open(slug: string, seed: number): Promise<Bench> {
    const fake = new FakeProvider({ seed, rules: [] });
    const bench = new Bench(await createTestDb(), fake);
    await withoutTenant(bench.db, (tx) =>
      tx.insert(schema.organization).values({
        ...{ id: bench.orgId, name: slug, slug, country: "PT", defaultCurrency: "EUR" },
      }),
    );
    fake.nowSource = () => bench.clock.now().toString();
    // what the web app does with a webhook (apps/web, webhooks/channex)
    fake.webhookSink = async (hook) => {
      await bench.receive(hook);
    };
    return bench;
  }
  close = () => this.handle.close();

  get db() {
    return this.handle.db;
  }
  nowMs = () => this.clock.now().epochMilliseconds;
  /** The night `n` days from today in Lisbon. */
  night = (n: number) => this.clock.today("Europe/Lisbon").plusDays(n).toString();
  inOrg = <T>(fn: Parameters<typeof asSystem<T>>[2]) => asSystem(this.db, this.orgId, fn);

  /**
   * An empty queue and today's time: the database writes when something went out by its own clock, so
   * every test that compares the two starts with that one.
   */
  async startAgain(): Promise<void> {
    this.clock.set(new Date().toISOString());
    this.line = [];
    this.forget();
    this.worker = this.wiring();
    // the last test's own notices, before anybody else's
    this.fake.reportsPushes = false;
    await this.fake.flushWebhooks();
  }
  /** The queue no longer knows which jobs it has had. */
  forget = () => this.known.clear();

  readonly enqueue: Enqueue = async (queue, name, data, opts = {}) => {
    const id = opts.jobId ?? Id.next();
    if (this.known.has(id)) return;
    this.known.add(id);
    this.line.push({ queue, name, data, id, due: this.nowMs() + (opts.delayMs ?? 0) });
  };

  /** Send what waits in the outbox; `publish` may lose it on the way. */
  drain(publish?: OutboxPublisher["publish"]): Promise<number> {
    return drainOutbox(this.db, {
      publish:
        publish ??
        ((e) => this.enqueue(routeEvent(e.type).queue, e.type, e, { jobId: e.dedupeKey })),
    });
  }

  /** Send what waits in the outbox, then run every job that is due, until there is nothing left. */
  async work(): Promise<void> {
    for (let round = 0; round < 400; round += 1) {
      const sent = await this.drain();
      const next = this.line.findIndex((j) => j.due <= this.nowMs());
      if (next < 0) {
        if (sent > 0) continue;
        return;
      }
      const [job] = this.line.splice(next, 1);
      await this.run(job!, async (ms) => {
        this.line.push({ ...job!, due: this.nowMs() + ms });
      });
    }
    throw new Error("the queue never gets empty");
  }
  async run(job: Omit<Job, "due">, delay: (ms: number) => Promise<void>): Promise<void> {
    const { queue, name, data, id } = job;
    const deps = buildWorkerDeps(this.worker);
    await handleQueueJob(this.worker, deps, queue, name, data, { id, delay }, this.enqueue);
  }
  /** A job of the timetable, and everything that follows from it. */
  async runOnTime(name: string): Promise<void> {
    await this.enqueue(QUEUES.system, name, { name });
    await this.work();
  }

  /** A home with one rate plan, provisioned on Channex and live: one place, or a room type of several. */
  async listing(title: string, rooms = 1): Promise<Listing> {
    const created = await withTenant(
      this.db,
      { orgId: this.orgId, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, this.orgId),
            ...{ clock: this.clock, orgId: this.orgId, horizonDays: 40 },
            webhookCredentials: async () => ({
              token: Id.next(),
              secretSealed: await this.crypto.seal("secret"),
            }),
          },
          {
            ...{ title, currency: "EUR", timezone: "Europe/Lisbon" },
            ...(rooms === 1
              ? { kind: "single_unit" }
              : {
                  kind: "multi_unit",
                  roomTypes: [
                    { title: "Double", countOfRooms: rooms, occAdults: 2, occChildren: 0 },
                  ],
                  ratePlans: [{ title: "Standard", baseRateMinor: 10_000 }],
                }),
          },
        ),
    );
    if (!created.ok) throw created.error;
    return this.settle(created.value.property.id);
  }

  /** Take over a property that is on Channex already, and run its setup to the end. */
  async adopt(remoteId: string): Promise<Listing> {
    const r = await this.inOrg((tx) => adoptRemoteProperty(this.worker, tx, this.orgId, remoteId));
    if (!r.ok) throw r.error;
    return this.settle(r.value.propertyId);
  }

  /** A new property, set up on Channex and live. */
  async settle(propertyId: string): Promise<Listing> {
    await runProvisioning(
      { ...this.worker, callbackBase: "https://pms.example" },
      { orgId: this.orgId, propertyId },
    );
    await this.work();
    const ids = await this.inOrg((tx) =>
      new DrizzlePropertyRepository(tx, this.orgId).idMap(propertyId),
    );
    const listing = {
      propertyId,
      plan: ids.ratePlans[0]!.local,
      room: ids.roomTypes[0]!.local,
      remote: {
        property: ids.property.remote,
        plan: ids.ratePlans[0]!.remote,
        room: ids.roomTypes[0]!.remote,
      },
    };
    this.listings.set(listing.remote.property, listing);
    return listing;
  }

  /** As the web app takes it in (apps/web, webhooks/channex). */
  async receive(hook: WebhookPayload, bytes = 1_000): Promise<void> {
    const about = this.listings.get(hook.property_id);
    if (!about) return;
    await receiveWebhook(
      { db: this.db, clock: this.clock, crypto: this.crypto },
      { orgId: this.orgId, propertyId: about.propertyId },
      readNotice(JSON.stringify(hook), bytes)!,
    );
  }

  private wiring(): WorkerWiring {
    return {
      ...{ db: this.db, provider: this.fake, clock: this.clock, crypto: this.crypto },
      ...{ log: this.log, mailer: { send: async () => {} }, push: noPush },
      ...{ payments: new FakePaymentProvider(), payouts: new FakePayoutProvider() },
      ...{ billing: new FakeBillingProvider(), calendars: new FakeCalendarReader() },
      // the first of a listing's nights is pushed more often than a minute of the real limit allows
      limiter: new TokenBucket(this.clock, { baseRatePerSecond: 10, burst: 1000 }),
      breaker: new MemoryCircuitBreaker(this.clock),
      lease: memoryLease(),
      sha256Hex: (v) => this.crypto.sha256Hex(v),
      ...{ appUrl: "http://localhost", hosted: false, sellerCountry: "PT", realtime: null },
    };
  }
}
