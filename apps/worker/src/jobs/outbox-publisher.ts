import type { Queue } from "bullmq";
import type { DomainEvent } from "@pms/core";
import { drainOutbox, type Db, type OutboxPublisher } from "@pms/db";
import { logRefused, routeEvent } from "@pms/jobs";
import type { Logger, QueueName } from "@pms/runtime";
import { jobIdOf } from "../queue.js";

export { routeEvent };

/**
 * An event is written once, so its job is tried again when it fails: eight times in about ten
 * minutes. What is still undone then the sweeps find (spec 05 §5.4.4).
 */
const RETRIES = { attempts: 8, backoff: { type: "exponential", delay: 5_000 } } as const;

export function bullPublisher(queues: Record<QueueName, Queue>, log: Logger): OutboxPublisher {
  return {
    refused: logRefused(log),
    publish: async (event: DomainEvent) => {
      const { queue, priority } = routeEvent(event.type);
      await queues[queue].add(event.type, event, {
        jobId: jobIdOf(event.dedupeKey),
        priority,
        ...RETRIES,
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });
    },
  };
}

/** Poll loop: drain until empty, then sleep. Returns a stop function. */
export function startOutboxPublisher(
  db: Db,
  publisher: OutboxPublisher,
  opts: { intervalMs: number; onError: (e: unknown) => void },
): () => Promise<void> {
  let running = true;
  let current: Promise<void> = Promise.resolve();
  const tick = async () => {
    while (running) {
      try {
        let n = 0;
        do n = await drainOutbox(db, publisher);
        while (n > 0 && running);
      } catch (e) {
        opts.onError(e);
      }
      await new Promise((r) => setTimeout(r, opts.intervalMs));
    }
  };
  current = tick();
  return async () => {
    running = false;
    await current;
  };
}
