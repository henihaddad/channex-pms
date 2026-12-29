import type { Redis } from "ioredis";
import { buildWorkerDeps, handleQueueJob, type WorkerWiring } from "@pms/jobs";
import { QUEUES, type QueueName } from "@pms/runtime";
import { startOutboxPublisher } from "./jobs/outbox-publisher.js";
import { bullEnqueue, bullPublisher, bullWorkers, type Queues } from "./jobs/queues.js";

const CONCURRENCY: Partial<Record<QueueName, number>> = {
  [QUEUES.ariPush]: 4,
  [QUEUES.webhookIngest]: 8,
  [QUEUES.reconcileAri]: 1,
  [QUEUES.messagesSync]: 2,
  [QUEUES.automationRun]: 1,
  [QUEUES.notifyDeliver]: 4,
  [QUEUES.system]: 2,
};

export interface WorkerParts {
  wiring: WorkerWiring;
  redis: Redis;
  queues: Queues;
  /** Jobs at a time on a queue that has no number of its own. */
  concurrency: number;
  /** How long to wait before looking into an empty outbox again. */
  outboxEveryMs: number;
  /** The queues' own prefix, when they have one. */
  prefix?: string;
}

/** Starts a consumer on every queue, and the publisher that fills them. Returns how to stop. */
export function startWorker(p: WorkerParts): () => Promise<void> {
  const { log, db } = p.wiring;
  const deps = buildWorkerDeps(p.wiring);
  const enqueue = bullEnqueue(p.queues);
  const workers = bullWorkers({
    connection: p.redis,
    concurrency: (queue) => CONCURRENCY[queue] ?? p.concurrency,
    run: (queue, name, data, ctl) =>
      handleQueueJob(p.wiring, deps, queue, name, data, ctl, enqueue),
    log,
    ...(p.prefix ? { prefix: p.prefix } : {}),
  });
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
