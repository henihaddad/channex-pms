import type { Queue } from "bullmq";
import type { DomainEvent } from "@pms/core";
import { drainOutbox, type Db, type OutboxPublisher } from "@pms/db";
import { routeEvent } from "@pms/jobs";
import type { QueueName } from "@pms/runtime";

export { routeEvent };

export function bullPublisher(queues: Record<QueueName, Queue>): OutboxPublisher {
  return {
    publish: async (event: DomainEvent) => {
      const { queue, priority, attempts } = routeEvent(event.type);
      await queues[queue].add(event.type, event, {
        jobId: event.dedupeKey,
        priority,
        ...(attempts ? { attempts, backoff: { type: "exponential", delay: 15_000 } } : {}),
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
