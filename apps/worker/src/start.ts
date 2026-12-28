import { Worker, type Queue } from "bullmq";
import type { Redis } from "ioredis";
import { buildWorkerDeps, handleQueueJob, type WorkerWiring } from "@pms/jobs";
import { QUEUES, type QueueName } from "@pms/runtime";
import { bullPublisher, startOutboxPublisher } from "./jobs/outbox-publisher.js";
import { bullEnqueue, runJob } from "./queue.js";

const CONCURRENCY: Partial<Record<QueueName, number>> = {
  [QUEUES.ariPush]: 4,
  [QUEUES.webhookIngest]: 8,
  [QUEUES.reconcileAri]: 1,
  [QUEUES.messagesSync]: 2,
  [QUEUES.automationRun]: 1,
  [QUEUES.system]: 2,
};
const CONSUMED: QueueName[] = [
  QUEUES.ariPush,
  QUEUES.bookingProcess,
  QUEUES.webhookIngest,
  QUEUES.reconcileAri,
  QUEUES.messagesSync,
  QUEUES.automationRun,
  QUEUES.system,
];

export interface WorkerParts {
  wiring: WorkerWiring;
  redis: Redis;
  queues: Record<QueueName, Queue>;
  /** Jobs at a time on a queue that has no number of its own. */
  concurrency: number;
  /** How long to wait before looking into an empty outbox again. */
  outboxEveryMs: number;
  /** The queues' own prefix, when they have one. */
  prefix?: string;
}

/** Start a consumer on every queue, and the publisher that fills them. Returns how to stop. */
export function startWorker(p: WorkerParts): () => Promise<void> {
  const { log, db } = p.wiring;
  const deps = buildWorkerDeps(p.wiring);
  const enqueue = bullEnqueue(p.queues);
  const workers = CONSUMED.map(
    (queue) =>
      new Worker(
        queue,
        (job, token) =>
          runJob(job, token, (ctl) =>
            handleQueueJob(p.wiring, deps, queue, job.name, job.data, ctl, enqueue),
          ),
        {
          connection: p.redis,
          concurrency: CONCURRENCY[queue] ?? p.concurrency,
          ...(p.prefix ? { prefix: p.prefix } : {}),
        },
      ),
  );
  for (const w of workers) {
    w.on("failed", (job, err) =>
      log.error(
        {
          queue: w.name,
          job: job?.name,
          id: job?.id,
          attempt: job?.attemptsMade,
          of: job?.opts.attempts,
          err: err.message,
        },
        "job.failed",
      ),
    );
    // a lost connection to Redis; without a listener it ends the process
    w.on("error", (err) => log.error({ queue: w.name, err: err.message }, "worker.error"));
  }
  const stopOutbox = startOutboxPublisher(db, bullPublisher(p.queues, log), {
    intervalMs: p.outboxEveryMs,
    onError: (e) =>
      log.error({ err: e instanceof Error ? e.message : String(e) }, "outbox.publish.failed"),
  });
  return async () => {
    await stopOutbox();
    await Promise.all(workers.map((w) => w.close()));
  };
}
