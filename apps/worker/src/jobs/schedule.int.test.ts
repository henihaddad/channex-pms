import { randomUUID } from "node:crypto";
import { Queue, Worker, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEDULE } from "@pms/jobs";
import { byCharacter } from "@pms/core";
import { keepSchedule, KEPT, tidy } from "./schedule.js";

/** The self-hosted worker's timetable in a real Redis. */
const url = process.env.REDIS_URL;
describe.skipIf(!url)("the timetable", () => {
  const prefix = `test-${randomUUID()}`;
  let redis: Redis;
  let system: Queue;

  beforeAll(() => {
    redis = new Redis(url!, { maxRetriesPerRequest: null });
    system = new Queue("system", { connection: redis, prefix });
  });
  afterAll(async () => {
    await system.obliterate({ force: true });
    await system.close();
    await redis.quit();
  });

  const inRedis = async () => (await system.getJobSchedulers()).map((s) => s.key).sort(byCharacter);

  it("is what the code says, also after a job was renamed", async () => {
    await keepSchedule(system, [{ name: "old.name", every: 60_000 }, ...SCHEDULE]);
    expect(await inRedis()).toContain("old.name");
    await keepSchedule(system, SCHEDULE);
    expect(await inRedis()).toEqual(SCHEDULE.map((s) => s.name).sort(byCharacter));
  });

  it("tries a nightly job again, and leaves one that comes back in a minute", async () => {
    const next = await system.getJobs(["delayed", "waiting"]);
    const of = (name: string) => next.find((j) => j.name === name)!.opts;
    expect(of("horizon.extend")).toMatchObject({ attempts: 6, backoff: { type: "exponential" } });
    expect(of("heartbeat").attempts ?? 0).toBeLessThan(2);
  });

  describe("jobs that are over", () => {
    let few: Queue;
    beforeAll(() => {
      few = new Queue("few", { connection: redis, prefix });
    });
    afterAll(async () => {
      await few.obliterate({ force: true });
      await few.close();
    });
    const run = async (jobs: number, opts: JobsOptions) => {
      await few.addBulk(Array.from({ length: jobs }, () => ({ name: "tick", data: {}, opts })));
      const worker = new Worker("few", () => Promise.resolve(), {
        connection: new Redis(url!, { maxRetriesPerRequest: null }),
        prefix,
        concurrency: 20,
      });
      while ((await few.getWaitingCount()) + (await few.getActiveCount()) > 0)
        await new Promise((r) => setTimeout(r, 20));
      await worker.close();
      return few.getCompletedCount();
    };

    it("do not fill Redis", async () => {
      const [next] = await system.getJobs(["delayed", "waiting"]);
      expect(next!.opts).toMatchObject(KEPT);
      expect(await run(520, KEPT)).toBe(500);
    });

    it("go in portions where they have piled up for months", async () => {
      expect(await run(250, {})).toBe(750);
      expect(await tidy(few, { olderThanMs: 0, portion: 100 })).toBe(750);
      expect(await few.getCompletedCount()).toBe(0);
    });
  });
});
