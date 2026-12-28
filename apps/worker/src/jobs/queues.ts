import { DelayedError, Worker, type Job, type Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { DomainEvent } from "@pms/core";
import type { OutboxPublisher } from "@pms/db";
import { CONSUMED_QUEUES, routeEvent, type Enqueue, type JobControl } from "@pms/jobs";
import type { Logger, QueueName } from "@pms/runtime";

export type Queues = Record<QueueName, Queue>;

/**
 * BullMQ refuses a job id with a ":" in it, which parts its own Redis keys, and every dedupe key
 * of ours has one. The same key always gives the same id, so what arrives twice still runs once.
 */
export const jobIdOf = (key: string): string => key.replaceAll(":", "|");

/** Producer for the shared job runtime. */
export function bullEnqueue(queues: Queues): Enqueue {
  return async (queue, name, data, opts = {}) => {
    await queues[queue].add(name, data, {
      ...(opts.jobId ? { jobId: jobIdOf(opts.jobId) } : {}),
      ...(opts.delayMs ? { delay: opts.delayMs } : {}),
      ...(opts.attempts
        ? { attempts: opts.attempts, backoff: { type: "exponential", delay: 5_000 } }
        : {}),
      removeOnComplete: 500,
      removeOnFail: 500,
    });
  };
}

/** Outbox → BullMQ. An event that cannot be queued stays in the outbox, and the log says why. */
export function bullPublisher(queues: Queues, log: Pick<Logger, "error">): OutboxPublisher {
  return {
    publish: async (event: DomainEvent) => {
      const { queue, priority, attempts, firstWaitMs } = routeEvent(event.type);
      await queues[queue].add(event.type, event, {
        jobId: jobIdOf(event.dedupeKey),
        priority,
        attempts,
        backoff: { type: "exponential", delay: firstWaitMs },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });
    },
    refused: (event, error, tries) => {
      // the first time, and then now and again: it is tried every second
      if (tries === 1 || tries % 300 === 0)
        log.error(
          {
            type: event.type,
            dedupeKey: event.dedupeKey,
            tries,
            err: error instanceof Error ? error.message : String(error),
          },
          "outbox.event.refused",
        );
    },
  };
}

/** One worker for every queue that has a consumer (spec 04 §4.5). */
export function bullWorkers(o: {
  connection: Redis;
  concurrency: (queue: QueueName) => number;
  run: (queue: QueueName, name: string, data: unknown, ctl: JobControl) => Promise<void>;
  log: Pick<Logger, "error">;
  queues?: readonly QueueName[];
  prefix?: string;
}): Worker[] {
  return (o.queues ?? CONSUMED_QUEUES).map((queue) => {
    const worker = new Worker(
      queue,
      async (job: Job, token?: string) => {
        let laterMs: number | undefined;
        await o.run(queue, job.name, job.data, {
          id: String(job.id ?? job.name),
          delay: async (ms) => {
            laterMs = ms;
          },
        });
        if (laterMs === undefined) return;
        await job.moveToDelayed(Date.now() + laterMs, token);
        // tells BullMQ that the job was put off, not finished
        throw new DelayedError();
      },
      {
        connection: o.connection,
        concurrency: o.concurrency(queue),
        ...(o.prefix ? { prefix: o.prefix } : {}),
      },
    );
    worker.on("failed", (job, err) => {
      o.log.error(
        { queue, job: job?.name, id: job?.id, attempt: job?.attemptsMade, err: err.message },
        "job.failed",
      );
    });
    worker.on("error", (err) => {
      o.log.error({ queue, err: err.message }, "queue.failed");
    });
    return worker;
  });
}
