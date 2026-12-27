import type { Queue } from "bullmq";
import type { DomainEvent } from "@pms/core";
import { drainOutbox, type Db, type OutboxPublisher } from "@pms/db";
import { routeEvent } from "@pms/jobs";
import type { Logger, QueueName } from "@pms/runtime";

export { routeEvent };

/**
 * An event's key as a BullMQ job id. BullMQ keeps ":" for itself: an id holds none of them or
 * exactly two, anything else makes `add` throw, and `booking.revision_applied:<id>` has one. No key
 * of ours holds a "|".
 */
export const bullJobId = (key: string): string => key.replaceAll(":", "|");

export function bullPublisher(
  queues: Record<QueueName, Queue>,
  log?: Pick<Logger, "error">,
): OutboxPublisher {
  return {
    publish: async (event: DomainEvent) => {
      const { queue, priority } = routeEvent(event.type);
      await queues[queue].add(event.type, event, {
        jobId: bullJobId(event.dedupeKey),
        priority,
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });
    },
    refused: (event, error) =>
      log?.error(
        {
          type: event.type,
          dedupeKey: event.dedupeKey,
          err: error instanceof Error ? error.message : String(error),
        },
        "outbox.event.refused",
      ),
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
