import { afterEach, describe, expect, it, vi } from "vitest";
import { Queue, type Worker } from "bullmq";
import { Redis } from "ioredis";
import { Id, type DomainEvent } from "@pms/core";
import { QUEUES, type QueueName } from "@pms/runtime";
import { bullEnqueue, bullPublisher, bullWorkers, type Queues } from "./queues.js";

/** The real queue: what the outbox hands over has to come out at the other end. */
const open: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

function queues() {
  const prefix = `test-${Id.next()}`;
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null,
  });
  open.push(() => redis.quit());
  const all = Object.fromEntries(
    Object.values(QUEUES).map((name) => [name, new Queue(name, { connection: redis, prefix })]),
  ) as Queues;
  open.push(async () => {
    for (const q of Object.values(all)) {
      await q.obliterate({ force: true });
      await q.close();
    }
  });
  const log = { error: vi.fn() };
  const listen = (
    run: Parameters<typeof bullWorkers>[0]["run"],
    only?: readonly QueueName[],
  ): Worker[] => {
    const workers = bullWorkers({
      connection: redis,
      prefix,
      log,
      concurrency: () => 1,
      run,
      ...(only ? { queues: only } : {}),
    });
    open.push(() => Promise.all(workers.map((w) => w.close())));
    return workers;
  };
  return { all, log, listen };
}

const event = (type: string, dedupeKey: string): DomainEvent => ({
  id: Id.next(),
  orgId: Id.next(),
  type,
  aggregate: { kind: "test", id: Id.next() },
  payload: {},
  dedupeKey,
  occurredAt: new Date().toISOString(),
});

describe("the outbox and BullMQ", () => {
  it("delivers every event once, whatever its key looks like", async () => {
    const { all, log, listen } = queues();
    const got: string[] = [];
    listen(async (_queue, name) => {
      got.push(name);
    });
    const publisher = bullPublisher(all, log);
    const a = Id.next();
    const events = [
      event("webhook.received", `webhook.received:${a}`),
      event("booking.revision_applied", `booking.revision_applied:${a}`),
      event("ari.changed", `ari.changed:${a}:571`),
      event("message.deliver", `message.deliver:${a}`),
      event("thread.close", `thread.close:${a}:resolved:1766`),
      event("payout.execute", `payout.execute:${a}`),
      event("account.mail", `account.mail:owner_statement:${a}:1766`),
      event("notify.look", `notify.look:${a}:841`),
    ];
    // and again, as after a crash between the queue and the database
    for (const e of [...events, ...events]) await publisher.publish(e);
    await vi.waitFor(() => expect(got).toHaveLength(events.length), { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 200));
    expect([...got].sort()).toEqual(events.map((e) => e.type).sort());
    expect(log.error).not.toHaveBeenCalled();
  });

  it("runs a job that asked for more time again, and calls it no failure", async () => {
    const { all, log, listen } = queues();
    const at: number[] = [];
    const [worker] = listen(
      async (_queue, _name, _data, ctl) => {
        at.push(Date.now());
        if (at.length === 1) await ctl.delay(300);
      },
      [QUEUES.ariPush],
    );
    const done = new Promise((resolve) => worker!.once("completed", resolve));
    await bullEnqueue(all)(QUEUES.ariPush, "ari.changed", {}, { jobId: "reconcile:p:now:12" });
    await done;
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(290);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("tries an event again after a failure", async () => {
    const { all, log, listen } = queues();
    let tries = 0;
    const [worker] = listen(async () => {
      tries += 1;
      if (tries === 1) throw new Error("the database is restarting");
    }, [QUEUES.bookingProcess]);
    const done = new Promise((resolve) => worker!.once("completed", resolve));
    await bullPublisher(all, log).publish(event("booking.revision_applied", "k:1"));
    await done;
    expect(tries).toBe(2);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});
