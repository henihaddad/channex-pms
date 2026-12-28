import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { Id, type DomainEvent } from "@pms/core";
import { createLogger, QUEUES, type QueueName } from "@pms/runtime";
import { bullPublisher } from "./jobs/outbox-publisher.js";
import { bullEnqueue, runJob } from "./queue.js";

const url = process.env.REDIS_URL;

/** What the queue does with a job that fails, waits or comes twice (spec 04 §4.5); needs a Redis. */
describe.runIf(url)("jobs on a real queue", () => {
  const prefix = `test-${Id.next()}`;
  const said: string[] = [];
  /** What the next runs of a job do; nothing left means it succeeds. */
  const plan = new Map<string, Array<"fail" | "later">>();
  let redis: Redis;
  let queue: Queue;
  let worker: Worker;
  const queues = () => ({ [QUEUES.system]: queue }) as Record<QueueName, Queue>;

  beforeAll(async () => {
    redis = new Redis(url!, { maxRetriesPerRequest: null });
    queue = new Queue(QUEUES.system, { connection: redis, prefix });
    worker = new Worker(
      QUEUES.system,
      (job, token) =>
        runJob(job, token, async (ctl) => {
          const next = plan.get(job.name)?.shift();
          said.push(`${job.name} ${next ?? "done"}`);
          if (next === "later") await ctl.delay(20);
          if (next === "fail") throw new Error("a bad moment");
        }),
      { connection: redis, prefix, settings: { backoffStrategy: () => 20 } },
    );
    worker.on("error", (e) => said.push(`error ${e.message}`));
    await worker.waitUntilReady();
  });
  afterAll(async () => {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await redis.quit();
  });
  const settled = async (name: string, times: number): Promise<string[]> => {
    for (let i = 0; i < 200; i += 1) {
      if (said.filter((x) => x.startsWith(`${name} `)).length >= times) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 100)); // and nothing comes after
    return said.filter((x) => x.startsWith(`${name} `) || x.startsWith("error"));
  };

  it("a job that asks for later comes back, as often as it asks, and that is no failure", async () => {
    plan.set("patient", ["later", "later", "later", "later"]);
    await bullEnqueue(queues())(QUEUES.system, "patient", {}, { jobId: "patient", attempts: 1 });
    expect(await settled("patient", 5)).toEqual([
      ...Array(4).fill("patient later"),
      "patient done",
    ]);
    const job = await queue.getJob("patient");
    expect(await job?.getState()).toBe("completed");
  });

  it("an event that is published twice runs once, and one that fails is planned again", async () => {
    const event = (type: string): DomainEvent => ({
      id: Id.next(),
      orgId: Id.next(),
      type,
      aggregate: { kind: "property", id: Id.next() },
      payload: {},
      dedupeKey: `${type}:1`,
      occurredAt: "2026-09-01T12:00:00.000Z",
    });
    const publisher = bullPublisher(queues(), createLogger({ level: "silent", service: "test" }));
    const twice = event("twice");
    await publisher.publish(twice);
    await publisher.publish(twice);
    expect(await settled("twice", 1)).toEqual(["twice done"]);

    plan.set("broken", ["fail"]);
    await publisher.publish(event("broken"));
    expect(await settled("broken", 1)).toEqual(["broken fail"]);
    const job = await queue.getJob("broken_1");
    expect(await job?.getState()).toBe("delayed");
    expect(job).toMatchObject({ attemptsMade: 1, opts: { attempts: 8 } });
    await job?.promote();
    expect(await settled("broken", 2)).toEqual(["broken fail", "broken done"]);
  });
});
