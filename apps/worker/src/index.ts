import { DelayedError, Worker, type Job } from "bullmq";
import { QUEUES, type QueueName } from "@pms/runtime";
import { buildWorkerDeps, handleQueueJob, SCHEDULE, type Enqueue } from "@pms/jobs";
import { buildContainer } from "./container.js";
import { bullJobId, bullPublisher, startOutboxPublisher } from "./jobs/outbox-publisher.js";
import { workerWiring } from "./wiring.js";

/**
 * BullMQ adapter around the shared job runtime (@pms/jobs/worker). The
 * processors, the system-job table and the schedule live in the package so
 * apps/worker-cf runs the same code on Cloudflare Queues and Cron Triggers.
 */
const c = await buildContainer();
const log = c.log;
const { wiring, provider, processor } = workerWiring(c, process.env);
const deps = buildWorkerDeps(wiring);

const enqueue: Enqueue = async (queue, name, data, opts = {}) => {
  await c.queues[queue].add(name, data, {
    ...(opts.jobId ? { jobId: bullJobId(opts.jobId) } : {}),
    ...(opts.delayMs ? { delay: opts.delayMs } : {}),
    ...(opts.attempts
      ? { attempts: opts.attempts, backoff: { type: "exponential", delay: 5_000 } }
      : {}),
    removeOnComplete: 500,
    removeOnFail: 500,
  });
};

const CONCURRENCY: Partial<Record<QueueName, number>> = {
  [QUEUES.ariPush]: 4,
  [QUEUES.webhookIngest]: 8,
  [QUEUES.reconcileAri]: 1,
  [QUEUES.messagesSync]: 2,
  [QUEUES.automationRun]: 1,
  [QUEUES.notifyDeliver]: 2,
  [QUEUES.system]: 2,
};
const CONSUMED: QueueName[] = [
  QUEUES.ariPush,
  QUEUES.bookingProcess,
  QUEUES.webhookIngest,
  QUEUES.reconcileAri,
  QUEUES.messagesSync,
  QUEUES.automationRun,
  QUEUES.notifyDeliver,
  QUEUES.system,
];

const workers: Worker[] = CONSUMED.map(
  (queue) =>
    new Worker(
      queue,
      async (job: Job) => {
        let postponed = false;
        await handleQueueJob(
          wiring,
          deps,
          queue,
          job.name,
          job.data,
          {
            id: String(job.id ?? job.name),
            delay: async (ms) => {
              await job.moveToDelayed(Date.now() + ms, job.token);
              postponed = true;
            },
          },
          enqueue,
        );
        // how BullMQ is told that the job is not done but waits for its next turn
        if (postponed) throw new DelayedError();
      },
      {
        connection: c.redis,
        concurrency: CONCURRENCY[queue] ?? c.config.WORKER_CONCURRENCY,
      },
    ),
);

for (const w of workers) {
  w.on("failed", (job, err) =>
    log.error({ queue: w.name, job: job?.name, id: job?.id, err: err.message }, "job.failed"),
  );
  w.on("error", (err) => log.error({ queue: w.name, err: err.message }, "worker.queue_error"));
}

const stopOutbox = startOutboxPublisher(c.db.db, bullPublisher(c.queues, log), {
  intervalMs: 1000,
  onError: (e) =>
    log.error({ err: e instanceof Error ? e.message : String(e) }, "outbox.publish.failed"),
});

async function main(): Promise<void> {
  const system = c.queues[QUEUES.system];
  for (const s of SCHEDULE)
    await system.upsertJobScheduler(
      s.name,
      s.pattern ? { pattern: s.pattern } : { every: s.every ?? 60_000 },
      { name: s.name },
    );
  log.info(
    {
      queues: Object.values(QUEUES),
      driver: c.db.driver,
      provider,
      processor,
      concurrency: c.config.WORKER_CONCURRENCY,
    },
    "worker.started",
  );
}

async function shutdown(signal: string): Promise<void> {
  log.info({ signal }, "worker.shutdown");
  await stopOutbox();
  await Promise.all(workers.map((w) => w.close()));
  await c.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.message : String(err) }, "worker.start.failed");
  process.exit(1);
});
